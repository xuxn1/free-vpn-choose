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

module.exports = {
  host, port, webPort, apiUrl, cacheDir,
  openSubscriptionToken, openSubscriptionFormat,
  vpnPoolUrl, vpnPoolName, vpnPoolCheckIntervalMs, vpnPoolAutoClean,
};
