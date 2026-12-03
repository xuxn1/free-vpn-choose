const dns = require('node:dns').promises;
const net = require('node:net');

const DEFAULT_DOH_PROVIDERS = [
  'https://dns.alidns.com/resolve',
  'https://doh.pub/dns-query',
  'https://cloudflare-dns.com/dns-query',
];
const DEFAULT_CF_CIDR_URL = 'https://raw.githubusercontent.com/cmliu/cmliu/main/CF-CIDR.txt';
const CF_PORTS = [443, 2053, 2083, 2087, 2096, 8443];
const DEFAULT_CF_RANGES = [
  '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '162.158.0.0/15',
  '162.159.0.0/16', '172.68.0.0/16', '172.69.0.0/16', '172.70.0.0/16', '172.71.0.0/16',
  '188.114.96.0/20', '198.41.128.0/17', '173.245.48.0/20', '103.21.244.0/22',
  '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '197.234.240.0/22', '131.0.72.0/22',
];
const HTTP_TIMEOUT_MS = 15000;
const DOH_TIMEOUT_MS = 5000;
const MAX_TXT_TOKENS = 8;
const MAX_ADDRESSES_PER_DOMAIN = 20;
const MAX_PROXY_ADDRESSES = 2000;

function ipToInt(ip) {
  if (typeof ip !== 'string' || !/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return null;
  const parts = ip.split('.').map(Number);
  if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIp(value) {
  const number = value >>> 0;
  return [(number >>> 24) & 255, (number >>> 16) & 255, (number >>> 8) & 255, number & 255].join('.');
}

function parseCidr(cidr) {
  const text = String(cidr || '').trim();
  const separator = text.indexOf('/');
  if (separator <= 0) return null;
  const base = ipToInt(text.slice(0, separator));
  const prefix = Number(text.slice(separator + 1));
  if (base === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const hostBits = 32 - prefix;
  const size = hostBits === 0 ? 1 : 2 ** hostBits;
  const mask = hostBits === 0 ? 0xffffffff : ((0xffffffff << hostBits) >>> 0);
  const start = (base & mask) >>> 0;
  return { start, end: (start + size - 1) >>> 0 };
}

function regionLabel(domain) {
  const match = /^proxyip\.([a-z]{2,3})\./i.exec(String(domain || ''));
  return match ? match[1].toLowerCase() : 'global';
}

function normalizeHostPort(token, defaultPort = 443) {
  const text = String(token || '').trim().replace(/^["'\s]+|["'\s]+$/g, '');
  if (!text) return null;
  let host = text;
  let port = defaultPort;
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close === -1) return null;
    host = text.slice(1, close);
    const rest = text.slice(close + 1);
    if (rest.startsWith(':')) port = Number(rest.slice(1));
  } else if ((text.match(/:/g) || []).length === 1) {
    const colon = text.lastIndexOf(':');
    const candidate = Number(text.slice(colon + 1));
    if (Number.isInteger(candidate) && candidate > 0) {
      host = text.slice(0, colon);
      port = candidate;
    }
  }
  if (!host || /\s/.test(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) port = defaultPort;
  return [host, port];
}

function parseTxtAddresses(records) {
  const tokens = [];
  for (const record of records) {
    if (record.type !== 16) continue;
    let data = String(record.data || '');
    if (data.startsWith('"') && data.endsWith('"')) data = data.slice(1, -1);
    data = data.replace(/\\010/g, ',').replace(/\\n/g, ',').replace(/\n/g, ',');
    for (const part of data.split(',')) {
      const value = part.trim();
      if (value) tokens.push(value);
    }
  }
  return tokens;
}

function parsePreferredText(text) {
  let body = String(text || '').replace(/^\ufeff/, '').trim();
  if (!body) return [];
  const compact = body.replace(/\s/g, '');
  if (!body.includes('://') && /^[A-Za-z0-9+/_-]+={0,2}$/.test(compact) && compact.length % 4 !== 1) {
    try {
      body = Buffer.from(compact, 'base64').toString('utf8').trim();
    } catch {
      // Keep the original text when it is not valid Base64.
    }
  }
  const entries = [];
  for (const line of body.split(/\r?\n/)) {
    let token = line.trim();
    if (!token || token.startsWith('#')) continue;
    const at = token.lastIndexOf('@');
    if (token.includes('://') && at !== -1) token = token.slice(at + 1).split(/[/?#]/)[0];
    const parsed = normalizeHostPort(token);
    if (!parsed) continue;
    if (!net.isIP(parsed[0])) continue;
    entries.push({ ip: parsed[0], port: parsed[1] });
  }
  return entries;
}

function uniqueAddresses(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (!item || !item.ip) continue;
    const key = `${item.ip}|${item.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ip: item.ip, port: item.port, region: item.region || null, domain: item.domain || null });
  }
  return result;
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

class IpLibrary {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.lookup = options.lookup || dns.lookup;
    this.now = options.now || Date.now;
    this.logger = options.logger || console;
    this.enabled = options.enabled !== false;
    this.ttlMs = options.ttlMs || 6 * 60 * 60 * 1000;
    this.cfCidrUrl = options.cfCidrUrl || DEFAULT_CF_CIDR_URL;
    this.profile = options.profile || 'cf';
    this.proxyDomains = Array.isArray(options.proxyDomains) ? [...options.proxyDomains] : [];
    this.preferredUrls = Array.isArray(options.preferredUrls) ? [...options.preferredUrls] : [];
    this.cidrMirrors = Array.isArray(options.cidrMirrors) ? [...options.cidrMirrors] : [];
    this.dohProviders = Array.isArray(options.dohProviders) && options.dohProviders.length
      ? [...options.dohProviders] : [...DEFAULT_DOH_PROVIDERS];
    this.dohProvider = null;
    this.snapshot = null;
    this.refreshing = null;
  }

  cidrCandidates() {
    const urls = [this.cfCidrUrl, ...this.cidrMirrors];
    const match = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i.exec(this.cfCidrUrl);
    if (match) {
      const [, owner, repo, ref, path] = match;
      urls.push(
        `https://gcore.jsdelivr.net/gh/${owner}/${repo}@${ref}/${path}`,
        `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${path}`,
        `https://ghproxy.net/https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${path}`,
      );
    }
    return [...new Set(urls.map(url => String(url || '').trim()).filter(Boolean))];
  }

  cidrUrl() {
    if (this.profile === 'cf') return this.cfCidrUrl;
    if (/CF-CIDR\.txt$/i.test(this.cfCidrUrl)) return this.cfCidrUrl.replace(/CF-CIDR\.txt$/i, `CF-CIDR/${this.profile}.txt`);
    return `${this.cfCidrUrl.replace(/\/+$/, '')}/CF-CIDR/${this.profile}.txt`;
  }

  async httpText(url, timeoutMs) {
    const response = await this.fetchImpl(url, {
      headers: { 'user-agent': 'free-vpn-choose/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response.text();
  }

  async doh(domain, type) {
    const providers = this.dohProvider
      ? [this.dohProvider, ...this.dohProviders.filter(provider => provider !== this.dohProvider)]
      : this.dohProviders;
    let lastError = null;
    for (const provider of providers) {
      try {
        const answers = await this.dohOnce(provider, domain, type);
        this.dohProvider = provider;
        return answers;
      } catch (cause) {
        lastError = cause;
      }
    }
    throw lastError || new Error('DoH 不可用');
  }

  async dohOnce(provider, domain, type) {
    const url = new URL(provider);
    url.searchParams.set('name', domain);
    url.searchParams.set('type', type);
    const response = await this.fetchImpl(url.href, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`DoH ${type} 返回 ${response.status}`);
    const json = await response.json();
    const answers = Array.isArray(json?.Answer) ? json.Answer : [];
    return answers
      .filter(answer => answer && answer.data !== undefined)
      .map(answer => ({ type: Number(answer.type), data: String(answer.data), TTL: Number(answer.TTL) || 0 }));
  }

  async resolveHost(host) {
    const records = await this.doh(host, 'A').catch(() => []);
    const ipv4 = records.filter(record => record.type === 1).map(record => record.data);
    if (ipv4.length) return ipv4;
    const aaaa = await this.doh(host, 'AAAA').catch(() => []);
    return aaaa.filter(record => record.type === 28).map(record => record.data);
  }

  async resolveProxyDomain(domain) {
    const txt = await this.doh(domain, 'TXT').catch(() => []);
    let entries = parseTxtAddresses(txt)
      .map(token => normalizeHostPort(token))
      .filter(Boolean)
      .slice(0, MAX_TXT_TOKENS);
    if (!entries.length) {
      const a = await this.doh(domain, 'A').catch(() => []);
      entries = a.filter(record => record.type === 1).map(record => [record.data, 443]);
    }
    if (!entries.length) {
      const aaaa = await this.doh(domain, 'AAAA').catch(() => []);
      entries = aaaa.filter(record => record.type === 28).map(record => [record.data, 443]);
    }

    const addresses = [];
    for (const [host, port] of entries) {
      if (net.isIP(host)) {
        addresses.push({ ip: host, port });
        continue;
      }
      const resolved = await this.resolveHost(host);
      for (const ip of resolved.slice(0, MAX_ADDRESSES_PER_DOMAIN)) addresses.push({ ip, port });
    }
    return uniqueAddresses(addresses).slice(0, MAX_ADDRESSES_PER_DOMAIN * 2);
  }

  async loadEntry() {
    let ranges = [];
    let error = null;
    let source = this.cidrUrl();
    for (const candidate of this.cidrCandidates()) {
      try {
        const text = await this.httpText(candidate, HTTP_TIMEOUT_MS);
        const parsed = String(text)
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(line => line && !line.startsWith('#'))
          .map(parseCidr)
          .filter(Boolean);
        if (!parsed.length) throw new Error('内容为空');
        ranges = parsed;
        source = candidate;
        error = null;
        break;
      } catch (cause) {
        error = `CF-CIDR 拉取失败：${cause.message}`;
      }
    }
    if (!ranges.length) {
      ranges = DEFAULT_CF_RANGES.map(parseCidr).filter(Boolean);
      source = '内置默认 CF 段';
      error = error || 'CF-CIDR 不可用，已回退内置默认 CF 段';
    }
    return { ranges, source, error, rangesCount: ranges.length };
  }

  async loadProxy() {
    if (!this.proxyDomains.length) {
      return { regions: [], total: 0, error: null, addresses: [] };
    }
    const regions = [];
    await mapLimited(this.proxyDomains, 4, async domain => {
      try {
        const addresses = await this.resolveProxyDomain(domain);
        regions.push({ domain, region: regionLabel(domain), count: addresses.length, addresses, error: null });
      } catch (cause) {
        regions.push({ domain, region: regionLabel(domain), count: 0, addresses: [], error: cause.message });
      }
    });
    regions.sort((left, right) => left.domain.localeCompare(right.domain));
    const errors = regions.filter(item => item.error);
    const addresses = uniqueAddresses(regions.flatMap(item => item.addresses.map(entry => ({
      ...entry, region: item.region, domain: item.domain,
    })))).slice(0, MAX_PROXY_ADDRESSES);
    return {
      regions,
      total: addresses.length,
      addresses,
      error: errors.length ? `${errors.length} 个反代域名解析失败` : null,
      errors: errors.map(item => `${item.domain}: ${item.error}`),
    };
  }

  async loadPreferred() {
    if (!this.preferredUrls.length) return { count: 0, sources: 0, addresses: [], error: null };
    const addresses = [];
    const errors = [];
    for (const url of this.preferredUrls) {
      try {
        const text = await this.httpText(url, HTTP_TIMEOUT_MS);
        addresses.push(...parsePreferredText(text));
      } catch (cause) {
        errors.push(`${url}: ${cause.message}`);
      }
    }
    return {
      count: uniqueAddresses(addresses).length,
      sources: this.preferredUrls.length,
      addresses: uniqueAddresses(addresses),
      error: errors.length ? `${errors.length} 个优选 API 拉取失败` : null,
      errors,
    };
  }

  async refresh({ force = false } = {}) {
    if (!this.enabled) return this.status();
    if (this.snapshot && !force && this.now() - this.snapshot.atMs < this.ttlMs) return this.status();
    if (this.refreshing) return this.refreshing;
    const task = this.doRefresh().finally(() => { this.refreshing = null; });
    this.refreshing = task;
    return task;
  }

  async doRefresh() {
    const atMs = this.now();
    const [entry, proxy, preferred] = await Promise.all([
      this.loadEntry().catch(cause => ({
        ranges: DEFAULT_CF_RANGES.map(parseCidr).filter(Boolean),
        source: '内置默认 CF 段',
        error: cause.message,
        rangesCount: DEFAULT_CF_RANGES.length,
      })),
      this.loadProxy(),
      this.loadPreferred(),
    ]);
    this.snapshot = {
      at: new Date(atMs).toISOString(),
      atMs,
      entry,
      proxy,
      preferred,
    };
    // 优选 API 的结果只有在 CF 段内才能当作入口 IP 使用。
    if (preferred.addresses.length) {
      const detectionRanges = this.detectionRanges();
      preferred.addresses = preferred.addresses.filter(item => {
        const value = ipToInt(item.ip);
        return value !== null && detectionRanges.some(range => value >= range.start && value <= range.end);
      });
      preferred.count = preferred.addresses.length;
    }
    return this.status();
  }

  async ensureFresh() {
    if (!this.enabled) return this.status();
    if (!this.snapshot) return this.refresh({ force: true });
    if (this.now() - this.snapshot.atMs >= this.ttlMs) return this.refresh({ force: true });
    return this.status();
  }

  detectionRanges() {
    const source = this.snapshot?.entry?.ranges?.length ? this.snapshot.entry.ranges : [];
    return [...source, ...DEFAULT_CF_RANGES.map(parseCidr).filter(Boolean)];
  }

  isCloudflareIP(ip) {
    const value = ipToInt(ip);
    if (value === null) return false;
    return this.detectionRanges().some(range => value >= range.start && value <= range.end);
  }

  sampleEntry(count, options = {}) {
    const total = Math.max(0, Math.trunc(Number(count) || 0));
    const ports = Array.isArray(options.ports) && options.ports.length ? options.ports : CF_PORTS;
    const rng = typeof options.rng === 'function' ? options.rng : Math.random;
    const ranges = this.snapshot?.entry?.ranges?.length
      ? this.snapshot.entry.ranges
      : DEFAULT_CF_RANGES.map(parseCidr).filter(Boolean);
    if (!ranges.length || !total) return [];
    const seen = new Set();
    const result = [];
    let guard = total * 40;
    while (result.length < total && guard-- > 0) {
      const range = ranges[Math.floor(rng() * ranges.length) % ranges.length];
      const size = range.end - range.start + 1;
      if (size <= 0) continue;
      const value = (range.start + Math.floor(rng() * size)) >>> 0;
      const ip = intToIp(value);
      if (seen.has(ip)) continue;
      seen.add(ip);
      result.push({ ip, port: ports[Math.floor(rng() * ports.length) % ports.length] });
    }
    return result;
  }

  entryAddresses(count, options = {}) {
    const total = Math.max(0, Math.trunc(Number(count) || 0));
    if (!total) return [];
    const rng = typeof options.rng === 'function' ? options.rng : Math.random;
    const result = [];
    const seen = new Set();
    const preferred = [...(this.snapshot?.preferred?.addresses || [])].sort(() => rng() - 0.5);
    for (const entry of preferred) {
      if (result.length >= total) break;
      if (!net.isIP(entry.ip) || seen.has(entry.ip)) continue;
      seen.add(entry.ip);
      result.push({ ip: entry.ip, port: entry.port });
    }
    for (const entry of this.sampleEntry(total - result.length, { rng })) {
      if (seen.has(entry.ip)) continue;
      seen.add(entry.ip);
      result.push(entry);
    }
    return result;
  }

  proxyAddresses({ region = null, limit = 500 } = {}) {
    const addresses = this.snapshot?.proxy?.addresses || [];
    const normalized = region && region !== 'all' ? String(region).toLowerCase() : null;
    const filtered = normalized ? addresses.filter(item => item.region === normalized) : addresses;
    return filtered.slice(0, Math.max(1, Math.min(1000, Number(limit) || 500)));
  }

  status() {
    const snapshot = this.snapshot;
    return {
      enabled: this.enabled,
      updatedAt: snapshot?.at || null,
      entry: {
        ranges: snapshot?.entry?.rangesCount || 0,
        source: snapshot?.entry?.source || null,
        error: snapshot?.entry?.error || null,
      },
      proxy: {
        domains: this.proxyDomains.length,
        total: snapshot?.proxy?.total || 0,
        regions: (snapshot?.proxy?.regions || []).map(item => ({
          domain: item.domain, region: item.region, count: item.count, error: item.error,
        })),
        error: snapshot?.proxy?.error || null,
      },
      preferred: {
        sources: this.preferredUrls.length,
        count: snapshot?.preferred?.count || 0,
        error: snapshot?.preferred?.error || null,
      },
    };
  }
}

module.exports = { IpLibrary, CF_PORTS, DEFAULT_CF_RANGES, parseCidr, ipToInt, intToIp, regionLabel, normalizeHostPort, parseTxtAddresses, parsePreferredText };
