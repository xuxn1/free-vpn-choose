const crypto = require('node:crypto');
const net = require('node:net');
const YAML = require('yaml');

const PROTOCOLS = new Set(['vless', 'trojan', 'vmess', 'ss', 'hy2', 'hysteria2', 'socks5', 'http', 'https']);
const PROXY_PROTOCOLS = new Set(['socks5', 'http', 'https']);
const PROXY_DEFAULT_PORTS = { socks5: 1080, http: 80, https: 443 };
const SS_CIPHERS = new Set([
  'aes-128-gcm',
  'aes-192-gcm',
  'aes-256-gcm',
  'chacha20-ietf-poly1305',
  'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
]);

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function decodeBase64(value) {
  const clean = value.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(clean, 'base64').toString('utf8');
}

function parsePort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function parseUrl(raw) {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = parsePort(url.port);
  if (!host || !port) return null;
  return { url, host, port, name: decode(url.hash.slice(1)) };
}

// socks5:// 与 http(s):// 代理：http(s) 必须显式带端口，避免把订阅里的普通网址当成节点。
function parseProxyUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const scheme = url.protocol.replace(':', '').toLowerCase();
  if (!PROXY_PROTOCOLS.has(scheme)) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const explicit = url.port ? parsePort(url.port) : null;
  if (scheme !== 'socks5' && !explicit) return null;
  const port = explicit || PROXY_DEFAULT_PORTS[scheme];
  if (!host || !port) return null;
  const username = decode(url.username);
  const password = decode(url.password);
  return {
    url,
    host,
    port,
    name: decode(url.hash.slice(1)),
    username,
    password,
    scheme,
    explicitPort: Boolean(explicit),
  };
}

function parseVmess(raw) {
  const body = raw.slice(raw.indexOf('://') + 3).split('#', 1)[0];
  try {
    const data = JSON.parse(decodeBase64(body));
    const host = String(data.add || '').trim();
    const port = parsePort(data.port);
    if (!host || !port) return null;
    return { host, port, name: String(data.ps || ''), data };
  } catch {
    return null;
  }
}

function parseSs(raw) {
  const body = raw.slice(5);
  const main = body.split(/[?#]/, 1)[0];
  let expanded = raw;
  if (!main.includes('@')) {
    const decoded = decodeBase64(main);
    if (!decoded.includes('@')) return null;
    expanded = `ss://${decoded}${body.slice(main.length)}`;
  }
  const parsed = parseUrl(expanded);
  if (!parsed) return null;
  const user = decode(parsed.url.username);
  const password = decode(parsed.url.password);
  let method = user;
  let secret = password;
  if (!secret) {
    const decoded = decodeBase64(user);
    const separator = decoded.indexOf(':');
    if (separator !== -1) {
      method = decoded.slice(0, separator);
      secret = decoded.slice(separator + 1);
    }
  }
  return { ...parsed, method, secret };
}

function countryFromName(name) {
  const flag = name.match(/[\u{1F1E6}-\u{1F1FF}]{2}/u);
  if (flag) {
    return [...flag[0]].map((part) => String.fromCharCode(part.codePointAt(0) - 0x1f1e6 + 65)).join('');
  }
  const labelled = name.match(/(?:^|[\s|\[(])(US|CA|GB|UK|DE|FR|NL|RU|JP|HK|SG|KR|AU|IT|ES|TR|AE|IN|BR|CH|SE|FI|PL|TW)(?=$|[\s|\])])/i);
  return labelled ? (labelled[1].toUpperCase() === 'UK' ? 'GB' : labelled[1].toUpperCase()) : null;
}

function cityFromName(name) {
  const marker = name.match(/\u00a9\ufe0f?\s*([A-Za-z][A-Za-z .'-]{1,40}?)(?=\s*(?:\u{1F17F}|ping:|\||$))/iu);
  if (marker) return marker[1].trim();
  const labelled = name.match(/\bcity\s*[:=]\s*([A-Za-z][A-Za-z .'-]{1,40})/i);
  return labelled ? labelled[1].trim() : null;
}

function parseLink(raw, source, legacy = false) {
  if (typeof raw !== 'string') return null;
  const link = raw.trim().replace(/^\ufeff/, '').replace(/&amp;/gi, '&');
  const protocol = link.match(/^([a-z0-9]+):\/\//i)?.[1].toLowerCase();
  if (!PROTOCOLS.has(protocol)) return null;

  let parsed;
  try {
    parsed = protocol === 'vmess' ? parseVmess(link)
      : protocol === 'ss' ? parseSs(link)
        : PROXY_PROTOCOLS.has(protocol) ? parseProxyUrl(link)
          : parseUrl(link);
  } catch {
    parsed = null;
  }
  // 代理协议解析失败时直接跳过，避免普通网页链接混进节点列表。
  if (!parsed && PROXY_PROTOCOLS.has(protocol)) return null;
  if (!parsed) {
    const fragment = link.includes('#') ? decode(link.slice(link.lastIndexOf('#') + 1)) : '';
    const authority = link.slice(link.indexOf('://') + 3).split(/[/?#]/, 1)[0];
    const address = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : '';
    const host = address.replace(/^\[|\]$/g, '').split(':')[0] || null;
    const port = parsePort(address.split(':').at(-1));
    return {
      id: crypto.createHash('sha256').update(link).digest('hex'),
      name: fragment || `${protocol.toUpperCase()} 原始链接`,
      protocol: protocol === 'hysteria2' ? 'hy2' : protocol,
      host,
      port,
      country: countryFromName(fragment),
      city: cityFromName(fragment),
      ip: host && net.isIP(host) ? host : null,
      source,
      link,
      legacy: Boolean(legacy),
      invalid: true,
      tests: { google: null, telegram: null, cloudflare: null },
    };
  }

  const name = parsed.name || `${protocol.toUpperCase()} ${parsed.host}:${parsed.port}`;
  return {
    id: crypto.createHash('sha256').update(link).digest('hex'),
    name,
    protocol: protocol === 'hysteria2' ? 'hy2' : protocol,
    host: parsed.host,
    port: parsed.port,
    country: countryFromName(name),
    city: cityFromName(name),
    ip: net.isIP(parsed.host) ? parsed.host : null,
    source,
    link,
    legacy: Boolean(legacy),
    proxyCredentials: PROXY_PROTOCOLS.has(protocol)
      ? { username: parsed.username || '', password: parsed.password || '', tls: protocol === 'https' }
      : null,
    tests: { google: null, telegram: null, cloudflare: null },
  };
}

function booleanParam(value) {
  return value === '1' || value === 'true';
}

function addTls(proxy, query, security) {
  if (security === 'none' || security === 'false') return true;
  if (!['tls', 'reality'].includes(security)) return false;
  proxy.tls = true;
  if (query.get('sni')) proxy.servername = query.get('sni');
  if (query.get('fp')) proxy['client-fingerprint'] = query.get('fp');
  if (query.get('alpn')) proxy.alpn = query.get('alpn').split(',').filter(Boolean);
  if (booleanParam(query.get('allowInsecure')) || booleanParam(query.get('insecure'))) {
    proxy['skip-cert-verify'] = true;
  }
  if (security === 'reality') {
    if (!query.get('pbk')) return false;
    proxy['reality-opts'] = { 'public-key': query.get('pbk') };
    if (query.get('sid')) proxy['reality-opts']['short-id'] = query.get('sid');
  }
  return true;
}

function addTransport(proxy, query, network) {
  if (!network || network === 'tcp') {
    return !query.get('headerType') || query.get('headerType') === 'none';
  }
  if (network === 'ws') {
    proxy.network = 'ws';
    proxy['ws-opts'] = { path: query.get('path') || '/' };
    if (query.get('host')) proxy['ws-opts'].headers = { Host: query.get('host') };
    return true;
  }
  if (network === 'grpc') {
    proxy.network = 'grpc';
    proxy['grpc-opts'] = { 'grpc-service-name': query.get('serviceName') || '' };
    return !query.get('mode') || query.get('mode') === 'gun';
  }
  return false;
}

function hasUnknownParams(query, allowed) {
  return [...query.keys()].some((key) => !allowed.has(key));
}

function toClashProxy(node) {
  if (node?.clashProxy) return { ...structuredClone(node.clashProxy), name: node.name || node.clashProxy.name };
  if (!node || typeof node.link !== 'string') return null;
  const name = node.name || `${node.protocol} ${node.host}:${node.port}`;
  const common = { name, server: node.host, port: node.port };
  if (!common.server || !parsePort(common.port)) return null;

  // socks5 / http(s) 代理：Clash 原生支持这三类出站。
  if (['socks5', 'http', 'https'].includes(node.protocol)) {
    const parsed = parseProxyUrl(node.link);
    if (!parsed) return null;
    const proxy = { ...common, type: node.protocol === 'https' ? 'http' : node.protocol };
    if (parsed.username) proxy.username = parsed.username;
    if (parsed.password) proxy.password = parsed.password;
    if (node.protocol === 'https') proxy.tls = true;
    return proxy;
  }

  try {
    if (node.protocol === 'ss') {
      const ss = parseSs(node.link);
      if (!ss || !SS_CIPHERS.has(ss.method) || !ss.secret || ss.url.search) return null;
      return { ...common, type: 'ss', cipher: ss.method, password: ss.secret };
    }

    if (node.protocol === 'vmess') {
      const vmess = parseVmess(node.link);
      if (!vmess) return null;
      const data = vmess.data;
      const network = String(data.net || 'tcp').toLowerCase();
      const security = String(data.tls || '').toLowerCase();
      if (!data.id || !['', 'tls'].includes(security) || !['tcp', 'ws', 'grpc'].includes(network)) return null;
      if (network === 'tcp' && data.type && data.type !== 'none') return null;
      const alterId = Number(data.aid || 0);
      if (!Number.isInteger(alterId) || alterId < 0) return null;
      const proxy = { ...common, type: 'vmess', uuid: String(data.id), alterId, cipher: data.scy || 'auto' };
      if (security === 'tls') {
        proxy.tls = true;
        if (data.sni) proxy.servername = data.sni;
      }
      if (network === 'ws') {
        proxy.network = 'ws';
        proxy['ws-opts'] = { path: data.path || '/' };
        if (data.host) proxy['ws-opts'].headers = { Host: data.host };
      } else if (network === 'grpc') {
        proxy.network = 'grpc';
        proxy['grpc-opts'] = { 'grpc-service-name': data.path || '' };
      }
      return proxy;
    }

    const parsed = parseUrl(node.link);
    if (!parsed) return null;
    const query = parsed.url.searchParams;
    if (node.protocol === 'hy2') {
      if (hasUnknownParams(query, new Set(['sni', 'insecure', 'alpn', 'obfs', 'obfs-password', 'up', 'down']))) return null;
      const password = decode(parsed.url.username);
      if (!password) return null;
      const proxy = { ...common, type: 'hysteria2', password };
      for (const key of ['sni', 'obfs', 'obfs-password', 'up', 'down']) {
        if (query.get(key)) proxy[key] = query.get(key);
      }
      if (query.get('alpn')) proxy.alpn = query.get('alpn').split(',').filter(Boolean);
      if (booleanParam(query.get('insecure'))) proxy['skip-cert-verify'] = true;
      return proxy;
    }

    const allowed = new Set(['type', 'security', 'sni', 'fp', 'alpn', 'allowInsecure', 'insecure', 'host', 'path', 'serviceName', 'mode', 'headerType']);
    if (node.protocol === 'vless') {
      for (const key of ['encryption', 'flow', 'pbk', 'sid']) allowed.add(key);
    }
    if (hasUnknownParams(query, allowed)) return null;
    const network = query.get('type') || 'tcp';
    const security = query.get('security') || (node.protocol === 'trojan' ? 'tls' : 'none');
    if (node.protocol === 'vless') {
      if (query.get('encryption') && query.get('encryption') !== 'none') return null;
      if (query.get('flow') && query.get('flow') !== 'xtls-rprx-vision') return null;
      const uuid = decode(parsed.url.username);
      if (!uuid) return null;
      const proxy = { ...common, type: 'vless', uuid };
      if (query.get('flow')) proxy.flow = query.get('flow');
      if (!addTls(proxy, query, security) || !addTransport(proxy, query, network)) return null;
      return proxy;
    }
    if (node.protocol === 'trojan') {
      if (security !== 'tls') return null;
      const password = decode(parsed.url.username);
      if (!password) return null;
      const proxy = { ...common, type: 'trojan', password };
      if (!addTls(proxy, query, security) || !addTransport(proxy, query, network)) return null;
      return proxy;
    }
  } catch {
    return null;
  }
  return null;
}

function exportClash(nodes) {
  const proxies = [];
  const names = new Set();
  let omitted = 0;
  for (const node of nodes) {
    const proxy = toClashProxy(node);
    if (!proxy) {
      omitted += 1;
      continue;
    }
    if (names.has(proxy.name)) proxy.name = `${proxy.name} [${node.id?.slice(0, 8) || proxies.length + 1}]`;
    names.add(proxy.name);
    proxies.push(proxy);
  }
  return { content: YAML.stringify({ proxies }), included: proxies.length, omitted };
}

module.exports = { parseLink, toClashProxy, exportClash, parseProxyUrl, PROXY_PROTOCOLS };
