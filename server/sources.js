const fs = require('node:fs/promises');
const path = require('node:path');
const dns = require('node:dns').promises;
const net = require('node:net');
const geoip = require('geoip-lite');
const { cacheDir } = require('../config');
const { parseLink } = require('./links');

const SOURCE_BASE = process.env.SOURCE_BASE_URL || 'https://raw.githubusercontent.com/Hidashimora/free-vpn-anti-rkn/main/configs/';
const PAGES_BASE = 'https://hidashimora.github.io/free-vpn-anti-rkn/configs/';
const CDN_BASE = 'https://cdn.jsdelivr.net/gh/Hidashimora/free-vpn-anti-rkn@main/configs/';
const CACHE_FILE = path.resolve(cacheDir || path.join(__dirname, '..', '.cache'), 'sources.json');
const PROTOCOL_LINE = /^(?:vless|vmess|trojan|ss|hy2|hysteria2):\/\//i;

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
  return response.text();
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
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => PROTOCOL_LINE.test(line));
}

class SourceStore {
  constructor() {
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
    if (!this.controller.signal.aborted) void this.refresh();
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
    this.nodeById = all;
    this.sourceCount = this.activeSources.size + this.legacySources.size;
    this.version += 1;
    this.enrichmentGeneration += 1;
    void this.enrich(this.enrichmentGeneration);
  }

  async enrich(generation) {
    const hosts = new Map();
    for (const node of this.allNodes) {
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
    if (scope === 'all' && !this.legacyLoaded && !this.legacyLoading) void this.loadLegacy();
    return scope === 'all' ? this.allNodes : this.activeNodes;
  }
}

module.exports = { SourceStore, activeFiles, legacyFiles, extractLinks, mapLimited };
