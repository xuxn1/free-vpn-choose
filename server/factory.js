const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const geoip = require('geoip-lite');
const config = require('../config');
const { canonicalJson } = require('./subscriptions');

const TARGETS = ['google', 'telegram', 'cloudflare'];
const CF_SUFFIX = /\.(workers\.dev|pages\.dev)$/i;
const LEDGER_MAX = 5000;
const LEDGER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_CACHE_FILE = path.resolve(config.cacheDir || path.join(__dirname, '..', '.cache'), 'factory.json');

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function emptyTests() {
  return { google: null, telegram: null, cloudflare: null };
}

function normalizeProtocol(type) {
  const value = String(type || '').toLowerCase();
  return value === 'hysteria2' ? 'hy2' : value;
}

function decodeVmess(link) {
  try {
    const body = link.slice(link.indexOf('://') + 3).split('#', 1)[0];
    return JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function describeLink(link) {
  if (typeof link !== 'string') return null;
  const protocol = String(link.match(/^([a-z0-9]+):\/\//i)?.[1] || '').toLowerCase();
  if (!protocol) return null;
  if (protocol === 'vmess') {
    const data = decodeVmess(link);
    if (!data) return null;
    const host = String(data.add || '').trim();
    const port = Number(data.port);
    if (!host || !Number.isInteger(port)) return null;
    return {
      protocol: 'vmess',
      host,
      port,
      tls: String(data.tls || '').toLowerCase() === 'tls',
      network: String(data.net || 'tcp').toLowerCase(),
      sni: data.sni || null,
      hostHeader: data.host || null,
      path: data.path || null,
      credential: data.id || null,
    };
  }
  if (!['vless', 'trojan'].includes(protocol)) return null;
  try {
    const url = new URL(link);
    const query = url.searchParams;
    const security = String(query.get('security') || (protocol === 'trojan' ? 'tls' : 'none')).toLowerCase();
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = Number(url.port || 443);
    if (!host || !Number.isInteger(port)) return null;
    return {
      protocol,
      host,
      port,
      tls: security === 'tls',
      network: String(query.get('type') || 'tcp').toLowerCase(),
      sni: query.get('sni') || null,
      hostHeader: query.get('host') || null,
      path: query.get('path') || null,
      credential: decodeURIComponent(url.username || ''),
    };
  } catch {
    return null;
  }
}

function describeClash(proxy) {
  if (!proxy || typeof proxy !== 'object') return null;
  const protocol = normalizeProtocol(proxy.type);
  const host = typeof proxy.server === 'string' ? proxy.server.trim() : '';
  const port = Number(proxy.port);
  if (!host || !Number.isInteger(port)) return null;
  const ws = proxy['ws-opts'] || {};
  return {
    protocol,
    host,
    port,
    tls: proxy.tls === true,
    network: String(proxy.network || 'tcp').toLowerCase(),
    sni: proxy.servername || proxy.sni || null,
    hostHeader: ws.headers?.Host || ws.headers?.host || null,
    path: ws.path || null,
    credential: proxy.uuid || proxy.password || null,
  };
}

function describeNode(node) {
  if (!node) return null;
  if (node.clashProxy) return describeClash(node.clashProxy);
  return describeLink(node.link);
}

function preEligible(desc) {
  if (!desc) return false;
  if (!['vless', 'trojan', 'vmess'].includes(desc.protocol)) return false;
  if (!desc.tls) return false;
  if (!['ws', 'grpc'].includes(desc.network)) return false;
  if (!desc.credential) return false;
  // 入口 IP 变体依赖 SNI；目标本身就是 IP 且没有 SNI 时无法通过证书校验。
  if (net.isIP(desc.host) && !desc.sni) return false;
  return true;
}

function variantName(baseName, ip, port) {
  const prefix = String(baseName || '节点').trim().slice(0, 80) || '节点';
  return `${prefix} · 优选 ${ip}:${port}`;
}

function buildLink(link, desc, ip, port, name) {
  if (desc.protocol === 'vmess') {
    const data = decodeVmess(link);
    if (!data) return null;
    data.add = ip;
    data.port = port;
    data.ps = name;
    return `vmess://${Buffer.from(JSON.stringify(data)).toString('base64')}`;
  }
  try {
    const url = new URL(link);
    url.hostname = ip.includes(':') ? `[${ip}]` : ip;
    url.port = String(port);
    if (!url.searchParams.get('sni') && !net.isIP(desc.host)) url.searchParams.set('sni', desc.host);
    url.hash = name;
    return url.href;
  } catch {
    return null;
  }
}

function buildVariant(base, desc, ip, port, sourceName) {
  if (!base || !desc || !ip || !port) return null;
  const name = variantName(base.name, ip, port);
  const location = geoip.lookup(ip) || null;
  const country = location?.country || null;
  const city = location?.city || null;
  const common = {
    ...base,
    name,
    host: ip,
    port,
    ip,
    country,
    city,
    source: sourceName,
    sources: [sourceName],
    derived: true,
    parentId: base.id || null,
    tests: emptyTests(),
  };

  if (base.clashProxy) {
    const proxy = structuredClone(base.clashProxy);
    proxy.name = name;
    proxy.server = ip;
    proxy.port = port;
    if (!proxy.servername && !proxy.sni && !net.isIP(desc.host)) proxy.servername = desc.host;
    return { ...common, id: sha256(`clash:${canonicalJson(proxy)}`), link: null, clashProxy: proxy };
  }

  const link = buildLink(base.link, desc, ip, port, name);
  if (!link) return null;
  return { ...common, id: sha256(link), link, clashProxy: null };
}

class NodeFactory {
  constructor({ store, probe, library, options = {}, now = Date.now, lookup = dns.lookup, logger = console } = {}) {
    this.store = store;
    this.probe = probe;
    this.library = library;
    this.now = now;
    this.lookup = lookup;
    this.logger = logger;
    this.targetPoolSize = options.targetPoolSize ?? config.mintTargetPoolSize;
    this.intervalMs = options.intervalMs ?? config.mintIntervalMs;
    this.perBase = options.perBase ?? config.mintPerBase;
    this.maxPerRun = options.maxPerRun ?? config.mintMaxPerRun;
    this.scanLimit = options.scanLimit ?? config.mintScanLimit;
    this.promoteMinOk = options.promoteMinOk ?? config.mintPromoteMinOk;
    this.sourceName = options.sourceName || config.mintSourceName;
    this.poolEnabled = options.poolEnabled ?? Boolean(config.vpnPoolUrl);
    this.enabledDefault = options.enabledDefault ?? (config.mintEnabled && config.ipLibraryEnabled);
    this.lookupLimit = options.lookupLimit ?? 150;
    this.cacheFile = options.cacheFile || DEFAULT_CACHE_FILE;
    this.enabled = this.enabledDefault;
    this.running = false;
    this.lastRun = null;
    this.lastRunMs = 0;
    this.last = null;
    this.error = null;
    this.totalMinted = 0;
    this.totalPromoted = 0;
    this.seen = new Map();
    this.cfCache = new Map();
    this.lookupBudget = this.lookupLimit;
  }

  async initialize() {
    try {
      const cache = JSON.parse(await fs.readFile(this.cacheFile, 'utf8'));
      if (typeof cache.enabled === 'boolean') this.enabled = cache.enabled;
      this.lastRun = cache.lastRun || null;
      this.last = cache.last || null;
      this.totalMinted = Number(cache.totals?.minted) || 0;
      this.totalPromoted = Number(cache.totals?.promoted) || 0;
      this.seen = new Map(Object.entries(cache.seen || {}));
    } catch (cause) {
      if (cause.code !== 'ENOENT') this.error = `工厂账本读取失败：${cause.message}`;
    }
    this.pruneSeen();
    this.lastRunMs = this.lastRun ? Date.parse(this.lastRun) || 0 : 0;
  }

  pruneSeen() {
    const cutoff = this.now() - LEDGER_TTL_MS;
    for (const [id, at] of this.seen) {
      if (Date.parse(at) < cutoff) this.seen.delete(id);
    }
    if (this.seen.size > LEDGER_MAX) {
      const entries = [...this.seen.entries()].sort((left, right) => Date.parse(right[1]) - Date.parse(left[1]));
      this.seen = new Map(entries.slice(0, LEDGER_MAX));
    }
  }

  async save() {
    try {
      await fs.mkdir(path.dirname(this.cacheFile), { recursive: true });
      const payload = JSON.stringify({
        enabled: this.enabled,
        lastRun: this.lastRun,
        last: this.last,
        totals: { minted: this.totalMinted, promoted: this.totalPromoted },
        seen: Object.fromEntries(this.seen),
      });
      const tmp = `${this.cacheFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, payload, { mode: 0o600 });
      await fs.rename(tmp, this.cacheFile);
    } catch (cause) {
      this.error = `工厂账本保存失败：${cause.message}`;
    }
  }

  async setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    await this.save();
    return this.status();
  }

  shouldRun() {
    if (!this.enabled) return { run: false, reason: 'disabled' };
    if (this.running) return { run: false, reason: 'running' };
    if (this.probe?.testing) return { run: false, reason: 'probe-busy' };
    if (this.probe?.probeAvailable === false) return { run: false, reason: 'probe-unavailable' };
    if (!this.poolEnabled) return { run: false, reason: 'pool-disabled' };
    if (this.store.poolNodes.length >= this.targetPoolSize) return { run: false, reason: 'pool-full' };
    if (this.now() - this.lastRunMs < this.intervalMs) return { run: false, reason: 'interval' };
    return { run: true, reason: 'ready' };
  }

  status() {
    return {
      enabled: this.enabled,
      running: this.running,
      sourceName: this.sourceName,
      targetSize: this.targetPoolSize,
      poolCount: this.store.poolNodes.length,
      derivedCount: this.store.poolNodes.filter(node => node.derived).length,
      intervalMs: this.intervalMs,
      lastRun: this.lastRun,
      last: this.last,
      totals: { minted: this.totalMinted, promoted: this.totalPromoted },
      error: this.error,
      reason: this.shouldRun().reason,
      library: this.library?.status ? this.library.status() : null,
    };
  }

  resolveHost(host) {
    return Promise.resolve(this.lookup(host))
      .then(result => (typeof result === 'string' ? result : result?.address || null))
      .catch(() => null);
  }

  async isCloudflareHost(node, desc) {
    const host = node.host || desc?.host || '';
    if (!host) return false;
    if (net.isIP(host)) return this.library.isCloudflareIP(host);
    if (CF_SUFFIX.test(host)) return true;
    // 订阅补全阶段写入的 node.ip 可以直接判断，省掉一次 DNS。
    if (node.ip && net.isIP(node.ip) && this.library.isCloudflareIP(node.ip)) return true;
    if (this.cfCache.has(host)) return this.cfCache.get(host);
    // 每轮限制 DNS 次数，避免大量超时域名拖慢生成。
    if (this.lookupBudget <= 0) return false;
    this.lookupBudget -= 1;
    const address = await this.resolveHost(host);
    const value = Boolean(address && this.library.isCloudflareIP(address));
    this.cfCache.set(host, value);
    return value;
  }

  async selectBases(limit) {
    const lists = [this.store.poolNodes, this.store.activeNodes, this.store.customNodes];
    const scan = [];
    const seen = new Set();
    outer: for (const list of lists) {
      for (const node of list) {
        if (scan.length >= this.scanLimit) break outer;
        if (!node?.id || !node.host || node.invalid || node.derived || seen.has(node.id)) continue;
        seen.add(node.id);
        scan.push(node);
      }
    }
    for (let index = scan.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [scan[index], scan[swap]] = [scan[swap], scan[index]];
    }
    const prepared = [];
    for (const node of scan) {
      const desc = describeNode(node);
      if (!desc || !preEligible(desc)) continue;
      prepared.push({ node, desc });
    }
    const eligible = [];
    for (let index = 0; index < prepared.length && eligible.length < limit; index += 8) {
      const chunk = prepared.slice(index, index + 8);
      const flags = await Promise.all(chunk.map(item => this.isCloudflareHost(item.node, item.desc).catch(() => false)));
      for (let offset = 0; offset < chunk.length; offset += 1) {
        if (!flags[offset]) continue;
        eligible.push(chunk[offset]);
        if (eligible.length >= limit) break;
      }
    }
    return eligible;
  }

  countOk(node) {
    return TARGETS.filter(target => node.tests?.[target]?.status === 'ok').length;
  }

  finish(result) {
    const at = new Date(this.now()).toISOString();
    this.lastRun = at;
    this.lastRunMs = this.now();
    this.last = { ...result, at };
    this.pruneSeen();
    return { ...result, at };
  }

  async run(options = {}) {
    const force = options.force === true;
    if (this.running) return { reason: 'running', minted: 0, tested: 0, promoted: 0, skipped: 0 };
    const gate = this.shouldRun();
    if (!gate.run && !(force && gate.reason === 'interval')) {
      return { reason: gate.reason, minted: 0, tested: 0, promoted: 0, skipped: 0 };
    }
    this.running = true;
    this.error = null;
    this.lookupBudget = this.lookupLimit;
    try {
      await this.library.ensureFresh();
      const deficit = this.targetPoolSize - this.store.poolNodes.length;
      const limit = Math.max(0, Math.min(this.maxPerRun, deficit));
      if (!limit) return this.finish({ reason: 'pool-full', minted: 0, tested: 0, promoted: 0, skipped: 0 });

      const bases = await this.selectBases(Math.max(1, Math.ceil(limit / Math.max(1, this.perBase))));
      if (!bases.length) return this.finish({ reason: 'no-bases', minted: 0, tested: 0, promoted: 0, skipped: 0 });

      const candidates = [];
      const batchSeen = new Set();
      for (const { node: base, desc } of bases) {
        if (candidates.length >= limit) break;
        const wanted = Math.min(this.perBase, limit - candidates.length);
        const samples = this.library.entryAddresses(wanted * 3);
        let added = 0;
        for (const sample of samples) {
          if (added >= wanted || candidates.length >= limit) break;
          const variant = buildVariant(base, desc, sample.ip, sample.port, this.sourceName);
          if (!variant || batchSeen.has(variant.id)) continue;
          if (this.seen.has(variant.id) || this.store.nodeById.has(variant.id)) continue;
          batchSeen.add(variant.id);
          candidates.push(variant);
          added += 1;
        }
      }
      if (!candidates.length) {
        return this.finish({ reason: 'no-candidates', minted: 0, tested: 0, promoted: 0, skipped: bases.length });
      }

      this.store.registerCandidates(candidates);
      try {
        this.probe.start(candidates, 'all', 'quick');
        await this.probe.waitForCompletion();
        const promoted = candidates.filter(node => this.countOk(node) >= this.promoteMinOk);
        const promotedCount = promoted.length ? this.store.promoteDerived(promoted) : 0;
        for (const node of candidates) this.seen.set(node.id, new Date(this.now()).toISOString());
        this.totalMinted += candidates.length;
        this.totalPromoted += promotedCount;
        return this.finish({
          reason: 'done',
          minted: candidates.length,
          tested: candidates.length,
          promoted: promotedCount,
          skipped: 0,
        });
      } finally {
        this.store.releaseCandidates();
      }
    } catch (cause) {
      this.error = cause.message;
      this.logger.error(`[节点工厂] 运行失败：${cause.message}`);
      return this.finish({ reason: 'error', error: cause.message, minted: 0, tested: 0, promoted: 0, skipped: 0 });
    } finally {
      this.running = false;
      await this.save();
    }
  }

  purge() {
    return { removed: this.store.removeDerived() };
  }
}

module.exports = { NodeFactory, describeNode, preEligible, buildVariant, buildLink, TARGETS };
