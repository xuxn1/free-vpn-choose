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

module.exports = { host, port, webPort, apiUrl, cacheDir, openSubscriptionToken, openSubscriptionFormat };
