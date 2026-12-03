const fs = require('node:fs/promises');
const path = require('node:path');
const dns = require('node:dns').promises;
const net = require('node:net');
const crypto = require('node:crypto');
const geoip = require('geoip-lite');
const config = require('../config');
const { cacheDir } = config;
const { parseLink } = require('./links');
const { parseSubscription, MAX_SUBSCRIPTION_BYTES } = require('./subscriptions');

const SOURCE_BASE = process.env.SOURCE_BASE_URL || 'https://raw.githubusercontent.com/Hidashimora/free-vpn-anti-rkn/main/configs/';
const PAGES_BASE = 'https://hidashimora.github.io/free-vpn-anti-rkn/configs/';
const CDN_BASE = 'https://cdn.jsdelivr.net/gh/Hidashimora/free-vpn-anti-rkn@main/configs/';
const CACHE_FILE = path.resolve(cacheDir || path.join(__dirname, '..', '.cache'), 'sources.json');
const POOL_CACHE_FILE = path.resolve(cacheDir || path.join(__dirname, '..', '.cache'), 'vpn-pool.json');
const PROTOCOL_LINE = /^(?:vless|vmess|trojan|ss|hy2|hysteria2|socks5):\/\//i;
// http(s) 代理只有在显式带端口时才算节点，普通网页链接会被忽略。
const HTTP_PROXY_LINE = /^https?:\/\/[^\s/?#@]+(?::\d{1,5})(?:\/[^\s]*)?(?:#\S*)?$/i;

const activeFiles = [];
for (let i = 1; i <= 26; i += 1) activeFiles.push(`${i}.1.txt`, `${i}.2.txt`);
activeFiles.push('27.txt', '28.1.txt', '28.2.txt', '29.txt', '30.txt', '31.txt', '32.1.txt', '32.2.txt', '33.1.txt', '33.2.txt', '34.txt');

const legacyFiles = [];
for (let i = 3; i <= 26; i += 1) legacyFiles.push(`1.${i}.txt`);
for (let i = 1; i <= 26; i += 1) {
  if (![4, 7, 10, 12, 16, 18].includes(i)) legacyFiles.push(`${i}.txt`);
}
legacyFiles.push('28.txt', '32.txt', '33.txt', 'vpn.txt');

async function fetchText(url, timeoutMs = 15000, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), signal].filter(Boolean)),
    headers: { 'user-agent': 'free-vpn-choose/1.0' },
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  if (Number(response.headers.get('content-length')) > MAX_SUBSCRIPTION_BYTES) {
    await response.body?.cancel();
    throw new Error('订阅内容超过 10 MB');
  }
  if (!response.body) return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_SUBSCRIPTION_BYTES) {
      throw new Error('订阅内容超过 10 MB');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function mapLimited(items, limit, callback) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await callback(items[index], index);
    }
  });
  await Promise.all(workers);
}

function extractLinks(text) {
  return text.split(/\r?\n/).map(line => line.trim())
    .filter(line => PROTOCOL_LINE.test(line) || HTTP_PROXY_LINE.test(line));
}

class SourceStore {
  constructor(options = {}) {
    this.activeSources = new Map();
    this.legacySources = new Map();
    this.activeNodes = [];
    this.allNodes = [];
    this.nodeById = new Map();
    this.lastRefresh = null;
    this.refreshing = false;
    this.legacyLoading = false;
    this.legacyLoaded = false;
    this.sourceError = null;
    this.sourceCount = 0;
    this.version = 0;
    this.dnsCache = new Map();
    this.enrichmentGeneration = 0;
    this.controller = new AbortController();
    this.customSources = new Map();
    this.customNodes = [];
    this.customRefreshing = false;
    this.customLastRefresh = null;
    this.customSourceError = null;
    this.customCacheFile = options.customCacheFile || path.join(path.dirname(CACHE_FILE), 'subscriptions.json');
    this.ready = false;
    // VPN 池：单独维护的精选节点，定时检测后只保留可用节点。
    this.poolNodes = [];
    this.poolNodeById = new Map();
    this.poolLastRefresh = null;
    this.poolRefreshing = false;
    this.poolError = null;
    this.poolCacheFile = options.poolCacheFile || POOL_CACHE_FILE;
    // 节点工厂：每轮测速期间的临时候选，测速合格后晋升进 VPN 池。
    this.candidateNodes = [];
    this.candidateById = new Map();
  }

  registerCandidates(nodes) {
    this.candidateNodes = Array.isArray(nodes) ? nodes : [];
    this.candidateById = new Map(this.candidateNodes.map(node => [node.id, node]));
    for (const [id, node] of this.candidateById) this.nodeById.set(id, node);
    this.version += 1;
  }

  releaseCandidates() {
    for (const id of this.candidateById.keys()) {
      // 已晋升进池的节点必须保留在索引里。
      if (!this.poolNodeById.has(id)) this.nodeById.delete(id);
    }
    this.candidateNodes = [];
    this.candidateById = new Map();
    this.version += 1;
  }

  promoteDerived(nodes) {
    let promoted = 0;
    for (const node of nodes) {
      if (!node?.id || !node.host) continue;
      if (this.poolNodeById.has(node.id)) continue;
      const entry = {
        ...node,
        source: config.mintSourceName,
        sources: [config.mintSourceName],
        derived: true,
      };
      this.poolNodes.push(entry);
      this.poolNodeById.set(entry.id, entry);
      this.nodeById.set(entry.id, entry);
      promoted += 1;
    }
    if (promoted) {
      this.version += 1;
      void this.savePool();
    }
    return promoted;
  }

  removeDerived() {
    const removed = this.poolNodes.filter(node => node.derived);
    if (!removed.length) return 0;
    this.poolNodes = this.poolNodes.filter(node => !node.derived);
    this.poolNodeById = new Map(this.poolNodes.map(node => [node.id, node]));
    for (const node of removed) {
      if (this.nodeById.get(node.id) === node) this.nodeById.delete(node.id);
    }
    this.version += 1;
    void this.savePool();
    return removed.length;
  }

  async initializePool() {
    try {
      const cache = JSON.parse(await fs.readFile(this.poolCacheFile, 'utf8'));
      const entries = Array.isArray(cache.nodes) ? cache.nodes : [];
      this.rebuildPool(entries, false);
      this.poolLastRefresh = cache.lastRefresh || null;
    } catch (error) {
      if (error.code !== 'ENOENT') this.poolError = 'VPN 池缓存读取失败，将重新获取';
    }
    if (!this.controller.signal.aborted && config.vpnPoolUrl) void this.refreshPool();
  }

  rebuildPool(definitions = [], save = true) {
    const previous = this.poolNodeById;
    const pool = new Map();
    for (const definition of definitions) {
      if (!definition?.id || !definition.host) continue;
      const node = { ...definition };
      const old = previous.get(node.id) || this.nodeById.get(node.id);
      node.tests = old?.tests || { google: null, telegram: null, cloudflare: null };
      node.ip = old?.ip || node.ip;
      node.country = old?.country || node.country;
      node.city = old?.city || node.city;
      node.source = node.derived
        ? (node.source || config.mintSourceName)
        : config.vpnPoolName;
      node.sources = node.derived
        ? (Array.isArray(node.sources) && node.sources.length ? node.sources : [node.source])
        : [config.vpnPoolName];
      pool.set(node.id, node);
    }
    this.poolNodes = [...pool.values()];
    this.poolNodeById = pool;
    // 同步到统一索引，测速时 setResult 才能按 id 写回结果。
    for (const [id, node] of pool) {
      if (!this.nodeById.has(id)) this.nodeById.set(id, node);
    }
    this.version += 1;
    if (save) void this.savePool();
  }

  async savePool() {
    try {
      await fs.mkdir(path.dirname(this.poolCacheFile), { recursive: true });
      const tmp = `${this.poolCacheFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ nodes: this.poolNodes, lastRefresh: this.poolLastRefresh }), { mode: 0o600 });
      await fs.rename(tmp, this.poolCacheFile);
    } catch (error) {
      this.poolError = `VPN 池保存失败：${error.message}`;
    }
  }

  mergeRefreshedPool(fresh) {
    const mergedById = new Map(fresh.map(node => [node.id, node]));
    // 节点工厂晋升的派生节点不属于订阅内容，刷新订阅时必须保留。
    for (const node of this.poolNodes) {
      if (node.derived && !mergedById.has(node.id)) mergedById.set(node.id, node);
    }
    return [...mergedById.values()];
  }

  async refreshPool() {
    if (this.poolRefreshing || this.controller.signal.aborted || !config.vpnPoolUrl) return;
    this.poolRefreshing = true;
    try {
      const text = await fetchText(config.vpnPoolUrl, 20000, this.controller.signal);
      if (this.controller.signal.aborted) return;
      // 导入时清洗：parseSubscription 会解码 Base64/纯链接/Clash、校验协议与端口、按 id 去重。
      const fresh = parseSubscription(text, config.vpnPoolName);
      const previous = this.poolNodeById;
      // 与现有池合并：新节点带上旧节点已有的测速结果，实现“检测过的保留状态”。
      const merged = fresh.map(node => {
        const old = previous.get(node.id);
        return old ? { ...node, tests: old.tests, ip: old.ip, country: old.country, city: old.city } : node;
      });
      // 节点工厂晋升的派生节点不属于订阅内容，刷新订阅时必须保留。
      this.rebuildPool(this.mergeRefreshedPool(merged), false);
      this.poolLastRefresh = new Date().toISOString();
      this.poolError = null;
      await this.savePool();
    } catch (error) {
      if (!this.controller.signal.aborted) this.poolError = error.message;
    } finally {
      this.poolRefreshing = false;
    }
  }

  async initializeCustom() {
    try {
      const cache = JSON.parse(await fs.readFile(this.customCacheFile, 'utf8'));
      const entries = Array.isArray(cache.subscriptions) ? cache.subscriptions : [];
      for (const entry of entries) {
        if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || !Array.isArray(entry.nodes)) continue;
        this.customSources.set(entry.id, entry);
      }
      this.customLastRefresh = cache.lastRefresh || null;
      this.updateCustomError();
      this.rebuild();
    } catch (error) {
      if (error.code !== 'ENOENT') this.customSourceError = '保存的自定义订阅读取失败，请重新导入';
    }
  }

  subscriptions() {
    return [...this.customSources.values()].map(({ id, name, url, nodes, lastRefresh, error }) => ({
      id, name, url: url || null, nodeCount: nodes.length, lastRefresh, error: error || null,
    }));
  }

  poolStatus() {
    return {
      enabled: Boolean(config.vpnPoolUrl),
      url: config.vpnPoolUrl || null,
      name: config.vpnPoolName,
      nodeCount: this.poolNodes.length,
      derivedNodeCount: this.poolNodes.filter(node => node.derived).length,
      lastRefresh: this.poolLastRefresh,
      error: this.poolError,
      refreshing: this.poolRefreshing,
      autoClean: config.vpnPoolAutoClean,
      checkIntervalMs: config.vpnPoolCheckIntervalMs,
    };
  }

  updateCustomError() {
    const failed = [...this.customSources.values()].filter(entry => entry.error);
    this.customSourceError = failed.length ? `${failed.length} 个自定义订阅读取失败，保留上次的节点；请检查订阅后重试。` : null;
  }

  async saveCustom(sources = this.customSources, lastRefresh = this.customLastRefresh) {
    await fs.mkdir(path.dirname(this.customCacheFile), { recursive: true });
    const tmp = `${this.customCacheFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ subscriptions: [...sources.values()], lastRefresh }), { mode: 0o600 });
    await fs.rename(tmp, this.customCacheFile);
  }

  ensureCustomAvailable() {
    if (this.controller.signal.aborted) throw new Error('订阅服务已关闭');
    if (this.customRefreshing) {
      const error = new Error('正在更新自定义订阅，请稍后重试');
      error.status = 409;
      throw error;
    }
  }

  async addSubscription(input, suppliedName) {
    this.ensureCustomAvailable();
    if (typeof input !== 'string' || !input.trim()) throw new Error('请输入订阅地址或订阅内容');
    if (suppliedName !== undefined && typeof suppliedName !== 'string') throw new Error('订阅名称格式不正确');
    const name = suppliedName?.trim();
    if (name && name.length > 100) throw new Error('订阅名称不能超过 100 个字符');
    if (Buffer.byteLength(input, 'utf8') > MAX_SUBSCRIPTION_BYTES) throw new Error('订阅内容超过 10 MB');
    const value = input.trim();
    let url = null;
    if (/^https?:\/\//i.test(value) && !/[\r\n]/.test(value)) {
      try {
        const parsed = new URL(value);
        if (parsed.username || parsed.password) throw new Error('订阅地址不能包含用户名或密码');
        url = parsed.href;
      } catch {
        throw new Error('请输入有效的 HTTP 或 HTTPS 订阅地址');
      }
    }
    this.customRefreshing = true;
    try {
      const text = url ? await fetchText(url, 20000, this.controller.signal) : value;
      const sourceName = name || (url ? new URL(url).hostname : `自定义订阅 ${this.customSources.size + 1}`);
      const nodes = parseSubscription(text, sourceName);
      if (this.controller.signal.aborted) throw new Error('订阅服务已关闭');
      const existing = url && [...this.customSources.values()].find(entry => entry.url === url);
      const entry = { id: existing?.id || crypto.randomUUID(), name: sourceName, url, nodes, lastRefresh: new Date().toISOString(), error: null };
      const nextSources = new Map(this.customSources);
      nextSources.set(entry.id, entry);
      try {
        await this.saveCustom(nextSources, entry.lastRefresh);
      } catch (error) {
        throw new Error(`订阅保存失败：${error.message}`);
      }
      this.customSources = nextSources;
      this.customLastRefresh = entry.lastRefresh;
      this.updateCustomError();
      this.rebuild();
      return { subscription: this.subscriptions().find(item => item.id === entry.id), total: this.customNodes.length };
    } finally {
      this.customRefreshing = false;
    }
  }

  async removeSubscription(id) {
    this.ensureCustomAvailable();
    const entry = this.customSources.get(id);
    if (!entry) {
      const error = new Error('订阅不存在');
      error.status = 404;
      throw error;
    }
    this.customRefreshing = true;
    try {
      const nextSources = new Map(this.customSources);
      nextSources.delete(id);
      try { await this.saveCustom(nextSources); }
      catch (error) {
        throw new Error(`订阅保存失败：${error.message}`);
      }
      this.customSources = nextSources;
      this.updateCustomError();
      this.rebuild();
    } finally {
      this.customRefreshing = false;
    }
  }

  async refreshCustom() {
    if (this.customRefreshing || this.controller.signal.aborted) return;
    this.customRefreshing = true;
    try {
      await mapLimited([...this.customSources.values()].filter(entry => entry.url), 3, async entry => {
        if (this.controller.signal.aborted) return;
        try {
          const text = await fetchText(entry.url, 20000, this.controller.signal);
          const nodes = parseSubscription(text, entry.name);
          if (this.controller.signal.aborted) return;
          entry.nodes = nodes;
          entry.lastRefresh = new Date().toISOString();
          entry.error = null;
          this.customLastRefresh = entry.lastRefresh;
        } catch (error) {
          if (!this.controller.signal.aborted) entry.error = error.message;
        }
      });
      if (this.controller.signal.aborted) return;
      this.updateCustomError();
      this.rebuild();
      await this.saveCustom();
    } catch (error) {
      this.customSourceError = `自定义订阅保存失败：${error.message}`;
    } finally {
      this.customRefreshing = false;
    }
  }

  isFullyFailed(node) {
    return ['google', 'telegram', 'cloudflare'].every(target => {
      const test = node.tests?.[target];
      return test && ['failed', 'timeout', 'error', 'unstable', 'unsupported', 'unavailable'].includes(test.status);
    });
  }

  async removeFailedNodes(scope = 'active') {
    if (this.controller.signal.aborted) throw new Error('订阅服务已关闭');
    if (scope === 'pool') {
      // 池清理只关心池自身是否正在刷新，避免被主订阅刷新误挡。
      if (this.poolRefreshing) throw new Error('请等待 VPN 池刷新完成后再清理');
      const removedPool = new Set();
      for (const node of this.poolNodes) if (this.isFullyFailed(node)) removedPool.add(node.id);
      if (!removedPool.size) return { removed: 0 };
      const kept = this.poolNodes.filter(node => !removedPool.has(node.id));
      this.rebuildPool(kept, false);
      await this.savePool();
      return { removed: removedPool.size };
    }

    if (this.refreshing || this.customRefreshing) throw new Error('请等待订阅刷新完成后再清理');
    const removed = new Set();
    for (const node of this.nodes(scope)) {
      if (this.isFullyFailed(node)) removed.add(node.id);
    }
    if (!removed.size) return { removed: 0 };

    const filterLinks = links => links.filter(link => {
      const parsed = parseLink(link, 'cleanup', false);
      return !parsed || !removed.has(parsed.id);
    });
    if (scope === 'custom') {
      let changed = false;
      const nextSources = new Map();
      for (const [id, entry] of this.customSources) {
        const nodes = entry.nodes.filter(node => !removed.has(node.id));
        if (nodes.length !== entry.nodes.length) changed = true;
        nextSources.set(id, { ...entry, nodes });
      }
      if (changed) {
        await this.saveCustom(nextSources);
        this.customSources = nextSources;
      }
    } else {
      let activeChanged = false;
      let legacyChanged = false;
      for (const [file, links] of this.activeSources) {
        const next = filterLinks(links);
        if (next.length !== links.length) {
          this.activeSources.set(file, next);
          activeChanged = true;
        }
      }
      if (scope === 'all') {
        for (const [file, links] of this.legacySources) {
          const next = filterLinks(links);
          if (next.length !== links.length) {
            this.legacySources.set(file, next);
            legacyChanged = true;
          }
        }
      }
      if (activeChanged || legacyChanged) await this.saveCache();
    }
    this.rebuild();
    return { removed: removed.size };
  }

  close() {
    this.controller.abort();
    this.enrichmentGeneration += 1;
  }

  async initialize() {
    try {
      const cache = JSON.parse(await fs.readFile(CACHE_FILE, 'utf8'));
      this.activeSources = new Map(Object.entries(cache.active || {}));
      this.legacySources = new Map(Object.entries(cache.legacy || {}));
      this.lastRefresh = cache.lastRefresh || null;
      this.legacyLoaded = this.legacySources.size > 0;
      this.rebuild();
    } catch {
      // A missing or old cache should not prevent a fresh load.
    }
    this.ready = true;
    if (!this.controller.signal.aborted) void this.refresh();
  }

  // 首次订阅加载完成前，其它功能（例如本地出口）应等待，避免误判“没有可用节点”。
  async waitUntilReady(timeoutMs = 10000) {
    if (this.ready) return;
    const deadline = Date.now() + timeoutMs;
    while (!this.ready && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  async saveCache() {
    await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
    const payload = JSON.stringify({
      active: Object.fromEntries(this.activeSources),
      legacy: Object.fromEntries(this.legacySources),
      lastRefresh: this.lastRefresh,
    });
    const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
    await fs.writeFile(tmp, payload);
    await fs.rename(tmp, CACHE_FILE);
  }

  async fetchFiles(files, destination, preferMirror = false) {
    const errors = [];
    let count = 0;
    const bases = preferMirror ? [PAGES_BASE, SOURCE_BASE, CDN_BASE] : [SOURCE_BASE, PAGES_BASE, CDN_BASE];
    await mapLimited(files, preferMirror ? 4 : 6, async file => {
      if (this.controller.signal.aborted) return;
      let lastError;
      for (const base of [...new Set(bases)]) {
        if (this.controller.signal.aborted) return;
        try {
          const text = await fetchText(new URL(file, base).href, base === SOURCE_BASE ? 6500 : 15000, this.controller.signal);
          destination.set(file, extractLinks(text));
          count += 1;
          return;
        } catch (error) {
          lastError = error;
        }
      }
      errors.push(`${file}: ${lastError.message}`);
    });
    return { errors, count };
  }

  async refresh(includeLegacy = false) {
    if (this.refreshing || this.controller.signal.aborted) return;
    this.refreshing = true;
    try {
      let files = activeFiles;
      try {
        const counts = JSON.parse(await fetchText(new URL('counts.json', SOURCE_BASE).href, 15000, this.controller.signal));
        files = activeFiles.filter(file => counts[file.slice(0, -4)] !== 0);
      } catch {
        // The fixed manifest is enough when counts.json is unavailable.
      }
      const { errors, count } = await this.fetchFiles(files, this.activeSources);
      if (this.controller.signal.aborted) return;
      let refreshed = count;
      if (includeLegacy && this.legacyLoaded) {
        const legacy = await this.fetchFiles(legacyFiles, this.legacySources, true);
        errors.push(...legacy.errors);
        refreshed += legacy.count;
      }
      this.sourceCount = this.activeSources.size;
      this.sourceError = errors.length ? `${errors.length} 个来源读取失败：${errors.slice(0, 2).join('；')}` : null;
      if (refreshed) {
        this.lastRefresh = new Date().toISOString();
        this.rebuild();
        await this.saveCache();
      }
    } catch (error) {
      this.sourceError = error.message;
    } finally {
      this.refreshing = false;
    }
  }

  async loadLegacy() {
    if (this.legacyLoaded || this.legacyLoading || this.controller.signal.aborted) return;
    this.legacyLoading = true;
    try {
      const { errors, count } = await this.fetchFiles(legacyFiles, this.legacySources, true);
      this.legacyLoaded = count > 0 || this.legacySources.size > 0;
      if (errors.length) this.sourceError = `${errors.length} 个历史文件读取失败：${errors.slice(0, 2).join('；')}`;
      this.rebuild();
      if (count) await this.saveCache();
    } catch (error) {
      this.sourceError = error.message;
    } finally {
      this.legacyLoading = false;
    }
  }

  rebuild() {
    const previous = this.nodeById;
    const active = new Map();
    const all = new Map();
    const add = (sources, target, legacy) => {
      for (const [file, links] of sources) {
        for (const link of links) {
          const node = parseLink(link, file, legacy);
          if (!node) continue;
          const existing = target.get(node.id);
          if (existing) {
            if (!existing.sources.includes(file)) existing.sources.push(file);
            continue;
          }
          node.sources = [file];
          const old = previous.get(node.id);
          if (old) {
            node.tests = old.tests;
            node.ip = old.ip || node.ip;
            node.country = old.country || node.country;
            node.city = old.city || node.city;
          }
          target.set(node.id, node);
        }
      }
    };
    add(this.activeSources, active, false);
    for (const [id, node] of active) all.set(id, node);
    add(this.legacySources, all, true);
    this.activeNodes = [...active.values()];
    this.allNodes = [...all.values()];
    const custom = new Map();
    for (const entry of this.customSources.values()) {
      for (const definition of entry.nodes) {
        if (!definition?.id || !definition.host) continue;
        const duplicate = custom.get(definition.id);
        if (duplicate) {
          if (!duplicate.sources.includes(entry.name)) duplicate.sources.push(entry.name);
          continue;
        }
        const node = { ...definition, source: entry.name, sources: [entry.name] };
        const old = all.get(node.id) || previous.get(node.id);
        node.tests = old?.tests || { google: null, telegram: null, cloudflare: null };
        if (old) {
          node.ip = old.ip || node.ip;
          node.country = old.country || node.country;
          node.city = old.city || node.city;
        }
        custom.set(node.id, node);
      }
    }
    this.customNodes = [...custom.values()];
    const combined = new Map(all);
    for (const [id, node] of custom) if (!combined.has(id)) combined.set(id, node);
    for (const [id, node] of this.poolNodeById) if (!combined.has(id)) combined.set(id, node);
    for (const [id, node] of this.candidateById) combined.set(id, node);
    this.nodeById = combined;
    this.sourceCount = this.activeSources.size + this.legacySources.size;
    this.version += 1;
    this.enrichmentGeneration += 1;
    void this.enrich(this.enrichmentGeneration);
  }

  async enrich(generation) {
    const hosts = new Map();
    for (const node of this.nodeById.values()) {
      if (net.isIP(node.host)) {
        this.addGeo(node, node.host);
      } else if (node.ip) {
        this.addGeo(node, node.ip);
      } else if (node.host) {
        if (!hosts.has(node.host)) hosts.set(node.host, []);
        hosts.get(node.host).push(node);
      }
    }
    await mapLimited([...hosts], 20, async ([host, nodes]) => {
      if (generation !== this.enrichmentGeneration) return;
      let ip = this.dnsCache.get(host);
      if (ip === undefined) {
        try {
          ip = (await dns.lookup(host)).address;
        } catch {
          ip = null;
        }
        this.dnsCache.set(host, ip);
      }
      if (generation !== this.enrichmentGeneration) return;
      if (ip) {
        for (const node of nodes) {
          node.ip = ip;
          this.addGeo(node, ip);
        }
        this.version += 1;
      }
    });
  }

  addGeo(node, ip) {
    const location = geoip.lookup(ip);
    if (!location) return;
    if (!node.country) node.country = location.country || null;
    if (!node.city && !node.name.match(/[\u{1F1E6}-\u{1F1FF}]{2}/u)) node.city = location.city || null;
  }

  nodes(scope = 'active') {
    if (scope === 'pool') return this.poolNodes;
    if (scope === 'custom') return this.customNodes;
    if (scope === 'all' && !this.legacyLoaded && !this.legacyLoading) void this.loadLegacy();
    return scope === 'all' ? this.allNodes : this.activeNodes;
  }
}

module.exports = { SourceStore, activeFiles, legacyFiles, extractLinks, mapLimited };
