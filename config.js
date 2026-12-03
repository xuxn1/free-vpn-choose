function readPort(name, fallback) {
  const value = process.env[name] || fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} 必须是 1 到 65535 之间的端口号`);
  }
  return port;
}

const host = process.env.HOST || '127.0.0.1';
const port = readPort('PORT', 3100);
const webPort = readPort('WEB_PORT', 5175);
const apiHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
const apiUrl = `http://${apiHost.includes(':') ? `[${apiHost}]` : apiHost}:${port}`;
const cacheDir = process.env.CACHE_DIR;
const openSubscriptionToken = process.env.OPEN_SUBSCRIPTION_TOKEN || '';
const openSubscriptionFormat = process.env.OPEN_SUBSCRIPTION_FORMAT || 'base64';

// 内置 VPN 池订阅：持续维护的精选节点，独立成池、定时检测、只保留可用节点。
function readVpnPoolUrl() {
  const raw = process.env.VPN_POOL_URL;
  if (raw === undefined) return 'https://static.v2rayshare.net/2026/09/20260926.txt';
  const value = raw.trim();
  if (!value || value === '0' || value.toLowerCase() === 'none' || value.toLowerCase() === 'off') return '';
  return value;
}
const vpnPoolUrl = readVpnPoolUrl();
const vpnPoolName = process.env.VPN_POOL_NAME || 'VPN 池';
const vpnPoolCheckIntervalMs = Number(process.env.VPN_POOL_CHECK_INTERVAL_MS || 10 * 60 * 1000);
const vpnPoolAutoClean = process.env.VPN_POOL_AUTO_CLEAN !== '0';

// IP 库：CF 优选 IP（CIDR 采样）、反代 IP（DoH 解析）、可选优选 API 列表。
function readBool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(raw.trim().toLowerCase());
}
function readInt(name, fallback, min, max) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
function readList(raw, fallback = []) {
  if (raw === undefined) return fallback;
  return String(raw).split(/[,\s]+/).map(item => item.trim()).filter(Boolean);
}
function readProxyipDomains() {
  const raw = process.env.PROXYIP_DOMAINS;
  if (raw === undefined) {
    return [
      'proxyip.cmliussss.net',
      'proxyip.hk.cmliussss.net',
      'proxyip.jp.cmliussss.net',
      'proxyip.us.cmliussss.net',
      'proxyip.sg.cmliussss.net',
      'proxyip.de.cmliussss.net',
    ];
  }
  return readList(raw).map(value => value.replace(/^https?:\/\//i, '').split('/')[0].split('#')[0]).filter(Boolean);
}

const ipLibraryEnabled = readBool('IP_LIBRARY_ENABLED', true);
const ipLibraryRefreshMs = readInt('IP_LIBRARY_REFRESH_MS', 6 * 60 * 60 * 1000, 60 * 1000, 7 * 24 * 60 * 60 * 1000);
const cfCidrUrl = process.env.CF_CIDR_URL || 'https://raw.githubusercontent.com/cmliu/cmliu/main/CF-CIDR.txt';
const cfCidrProfile = ['cf', 'ct', 'cu', 'cmcc'].includes(String(process.env.CF_CIDR_PROFILE || '').toLowerCase())
  ? String(process.env.CF_CIDR_PROFILE).toLowerCase() : 'cf';
const cfCidrMirrors = readList(process.env.CF_CIDR_MIRRORS);
const dohUrls = readList(process.env.DOH_URLS, [
  'https://dns.alidns.com/resolve',
  'https://doh.pub/dns-query',
  'https://cloudflare-dns.com/dns-query',
]);
const proxyipDomains = readProxyipDomains();
const preferredIpUrls = readList(process.env.PREFERRED_IP_URLS);

// 节点工厂：用 IP 库派生入口变体，测速合格后晋升进 VPN 池。
const mintEnabled = readBool('MINT_ENABLED', true);
const mintIntervalMs = readInt('MINT_INTERVAL_MS', 10 * 60 * 1000, 60 * 1000, 24 * 60 * 60 * 1000);
const mintTargetPoolSize = readInt('MINT_TARGET_POOL_SIZE', 200, 1, 1000);
const mintPerBase = readInt('MINT_PER_BASE', 2, 1, 10);
const mintMaxPerRun = readInt('MINT_MAX_PER_RUN', 30, 1, 100);
const mintScanLimit = readInt('MINT_SCAN_LIMIT', 400, 10, 5000);
const mintPromoteMinOk = readInt('MINT_PROMOTE_MIN_OK', 1, 1, 3);
const mintSourceName = (process.env.MINT_SOURCE_NAME || '优选IP工厂').trim() || '优选IP工厂';
// 本地代理出口的监听地址：默认只监听本机，改为 0.0.0.0 可供局域网访问。
const egressHost = process.env.EGRESS_HOST || '127.0.0.1';

module.exports = {
  host, port, webPort, apiUrl, cacheDir,
  openSubscriptionToken, openSubscriptionFormat,
  vpnPoolUrl, vpnPoolName, vpnPoolCheckIntervalMs, vpnPoolAutoClean,
  ipLibraryEnabled, ipLibraryRefreshMs, cfCidrUrl, cfCidrProfile, cfCidrMirrors, dohUrls, proxyipDomains, preferredIpUrls,
  mintEnabled, mintIntervalMs, mintTargetPoolSize, mintPerBase, mintMaxPerRun, mintScanLimit,
  mintPromoteMinOk, mintSourceName, egressHost,
};
