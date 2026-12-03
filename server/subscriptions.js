const crypto = require('node:crypto');
const net = require('node:net');
const YAML = require('yaml');
const { parseLink } = require('./links');

const MAX_SUBSCRIPTION_BYTES = 10 * 1024 * 1024;
const CLASH_TYPES = new Set(['ss', 'vless', 'vmess', 'trojan', 'hysteria2', 'hy2', 'socks5', 'http']);

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function nodeFromClash(value, source) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const type = String(value.type || '').toLowerCase();
  const host = typeof value.server === 'string' ? value.server.trim() : '';
  const port = typeof value.port === 'number' || typeof value.port === 'string' && /^\d+$/.test(value.port)
    ? Number(value.port) : NaN;
  if (!CLASH_TYPES.has(type) || !host || /\s/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  // Names change while probing, so references to another proxy cannot be kept.
  if (value['dialer-proxy']) return null;
  const credential = ['vless', 'vmess'].includes(type) ? 'uuid' : 'password';
  // socks5 / http 代理允许无认证，因此不强制要求凭据字段。
  const credentialOptional = ['socks5', 'http'].includes(type);
  if (!credentialOptional) {
    if (!['string', 'number'].includes(typeof value[credential]) || String(value[credential]).length === 0) return null;
  }
  if (type === 'ss' && (typeof value.cipher !== 'string' || !value.cipher)) return null;
  let clashProxy;
  try {
    // Copy only an individual proxy, keeping its transport and TLS settings intact.
    // JSON also rejects cyclic YAML aliases that cannot be represented in the feed.
    clashProxy = JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
  const protocol = type === 'hysteria2' || type === 'hy2' ? 'hy2' : type;
  const name = typeof value.name === 'string' && value.name.trim()
    ? value.name.trim() : `${protocol.toUpperCase()} ${host}:${port}`;
  const flag = name.match(/[\u{1F1E6}-\u{1F1FF}]{2}/u);
  const country = flag
    ? [...flag[0]].map(part => String.fromCharCode(part.codePointAt(0) - 0x1f1e6 + 65)).join('')
    : null;
  const proxyCredentials = ['socks5', 'http'].includes(type)
    ? {
      username: typeof value.username === 'string' ? value.username : '',
      password: typeof value.password === 'string' ? value.password : '',
      tls: value.tls === true,
    }
    : null;
  clashProxy.name = name;
  clashProxy.type = protocol === 'hy2' ? 'hysteria2' : type;
  clashProxy.server = host;
  clashProxy.port = port;
  if (!credentialOptional) clashProxy[credential] = String(value[credential]);
  return {
    id: crypto.createHash('sha256').update(`clash:${canonicalJson(clashProxy)}`).digest('hex'),
    name,
    protocol,
    host,
    port,
    country,
    city: null,
    ip: net.isIP(host) ? host : null,
    source,
    link: null,
    clashProxy,
    proxyCredentials,
    legacy: false,
    tests: { google: null, telegram: null, cloudflare: null },
  };
}

function parseBody(text, source) {
  const nodes = text.split(/\r?\n/).map(line => parseLink(line, source)).filter(node => node && !node.invalid);
  if (nodes.length) return nodes;
  if (!/(?:^|[\s{,])(?:proxies|["']proxies["'])\s*:/m.test(text)) return [];
  try {
    const config = YAML.parse(text, { maxAliasCount: 50, prettyErrors: false });
    return Array.isArray(config?.proxies)
      ? config.proxies.map(proxy => nodeFromClash(proxy, source)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function parseSubscription(text, source = '自定义订阅') {
  if (typeof text !== 'string' || !text.trim()) throw new Error('请输入订阅地址或订阅内容');
  if (Buffer.byteLength(text, 'utf8') > MAX_SUBSCRIPTION_BYTES) throw new Error('订阅内容不能超过 10 MB');
  const clean = text.replace(/^\ufeff/, '').trim();
  let nodes = parseBody(clean, source);
  if (!nodes.length) {
    const encoded = clean.replace(/\s/g, '');
    if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded) && encoded.length % 4 !== 1) {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8').replace(/^\ufeff/, '').trim();
      nodes = parseBody(decoded, source);
    }
  }
  if (!nodes.length) throw new Error('订阅中没有可用节点，请使用节点链接、Base64 或 Clash YAML 格式');
  return [...new Map(nodes.map(node => [node.id, node])).values()];
}

module.exports = { parseSubscription, nodeFromClash, canonicalJson, MAX_SUBSCRIPTION_BYTES };
