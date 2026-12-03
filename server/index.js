const path = require('node:path');
const express = require('express');
const compression = require('compression');
const config = require('../config');
const crypto = require('node:crypto');
const { SourceStore } = require('./sources');
const { ProbeManager } = require('./probe');
const { IpLibrary } = require('./ip-library');
const { NodeFactory } = require('./factory');
const { EgressManager } = require('./egress');
const { exportClash } = require('./links');
const { initializeNetwork, getNetworkStatus, setSelectedInterface } = require('./network');

const EXPORT_FORMATS = new Set(['links', 'base64', 'clash', 'proxy', 'proxy-base64']);
const SUBSCRIPTION_FORMATS = new Set(['base64', 'links']);
const PROXY_EXPORT_PROTOCOLS = new Set(['socks5', 'http', 'https']);

function tokensEqual(left, right) {
  const a = Buffer.from(String(left), 'utf8');
  const b = Buffer.from(String(right), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// socks5/http(s) 代理地址列表：只有本身是代理协议的节点才有这种形式。
function buildProxyExport(nodes, format) {
  const entries = [];
  for (const node of nodes) {
    if (!node?.link || !PROXY_EXPORT_PROTOCOLS.has(node.protocol)) continue;
    const name = encodeURIComponent(node.name || `${node.protocol} ${node.host}:${node.port}`);
    entries.push(`${node.link.split('#')[0]}#${name}`);
  }
  if (!entries.length) return { error: '所选节点里没有 socks5/http 代理节点' };
  let content = `${entries.join('\n')}\n`;
  if (format === 'proxy-base64') content = Buffer.from(content, 'utf8').toString('base64');
  return {
    content,
    filename: format === 'proxy-base64' ? 'proxy-subscription.txt' : 'proxy-list.txt',
    included: entries.length,
    omitted: nodes.length - entries.length,
  };
}

function buildExport(nodes, format) {
  let content;
  let filename;
  let included;
  let omitted;
  if (format === 'links' || format === 'base64') {
    const links = nodes.map(node => node.link).filter(Boolean);
    if (!links.length) return { error: '所选节点没有可导出的链接，请选择 Clash YAML 格式' };
    content = `${links.join('\n')}\n`;
    if (format === 'base64') content = Buffer.from(content, 'utf8').toString('base64');
    filename = format === 'links' ? 'v2rayn-links.txt' : 'v2rayn-subscription.txt';
    included = links.length;
    omitted = nodes.length - links.length;
  } else if (format === 'clash') {
    const result = exportClash(nodes);
    content = result.content;
    filename = 'mihomo.yaml';
    included = result.included;
    omitted = result.omitted;
  } else if (format === 'proxy' || format === 'proxy-base64') {
    const result = buildProxyExport(nodes, format);
    if (result.error) return result;
    return result;
  } else {
    return { error: '未知导出格式' };
  }
  return { content, filename, included, omitted };
}

async function startServer(options = {}) {
  const host = options.host ?? config.host;
  const port = options.port ?? config.port;
  const app = express();
  const store = new SourceStore({
    customCacheFile: options.customCacheFile,
    poolCacheFile: options.poolCacheFile,
  });
  let probe;
  let library;
  let factory;
  let egress;
  app.use(compression());
  app.use(express.json({ limit: '20mb' }));

  app.get('/api/status', (req, res) => {
    res.json({
      probeAvailable: probe.probeAvailable,
      probeMessage: probe.probeMessage,
      probeError: probe.error,
      testing: probe.testing,
      testMode: probe.mode,
      progress: probe.progress,
      refreshing: store.refreshing,
      customRefreshing: store.customRefreshing,
      customSourceError: store.customSourceError,
      customLastRefresh: store.customLastRefresh,
      customNodeCount: store.customNodes.length,
      customSourceCount: store.customSources.size,
      vpnPoolEnabled: Boolean(config.vpnPoolUrl),
      vpnPoolNodeCount: store.poolNodes.length,
      vpnPoolLastRefresh: store.poolLastRefresh,
      vpnPoolError: store.poolError,
      vpnPoolRefreshing: store.poolRefreshing,
      factoryEnabled: Boolean(factory?.enabled),
      factoryRunning: Boolean(factory?.running),
      ipLibraryReady: Boolean(library?.snapshot),
      legacyLoading: store.legacyLoading,
      legacyLoaded: store.legacyLoaded,
      lastRefresh: store.lastRefresh,
      sourceError: store.sourceError,
      sourceCount: store.sourceCount,
      nodeCount: store.activeNodes.length,
      allNodeCount: store.allNodes.length,
      version: store.version,
    });
  });

  app.get('/api/nodes', (req, res) => {
    const scope = ['all', 'custom', 'pool'].includes(req.query.scope) ? req.query.scope : 'active';
    res.json({
      nodes: store.nodes(scope),
      updatedAt: scope === 'custom' ? store.customLastRefresh : scope === 'pool' ? store.poolLastRefresh : store.lastRefresh,
      sourceCount: scope === 'custom' ? store.customSources.size : scope === 'pool' ? (store.poolNodes.length ? 1 : 0) : scope === 'all' ? store.sourceCount : store.activeSources.size,
      legacyLoading: store.legacyLoading,
      legacyLoaded: store.legacyLoaded,
      version: store.version,
    });
  });

  app.post('/api/refresh', (req, res) => {
    if (req.body?.scope === 'custom') {
      if (probe.testing) return res.status(409).json({ error: '请等待测速结束后刷新订阅' });
      if (store.customRefreshing) return res.status(409).json({ error: '正在刷新自定义订阅' });
      void store.refreshCustom();
      return res.status(202).json({ message: '已开始刷新自定义订阅' });
    }
    if (store.refreshing) return res.status(409).json({ error: '正在刷新订阅' });
    void store.refresh(store.legacyLoaded);
    res.status(202).json({ message: '已开始刷新订阅' });
  });

  app.get('/api/subscriptions', (req, res) => {
    res.json({ subscriptions: store.subscriptions() });
  });

  app.post('/api/subscriptions', async (req, res) => {
    try {
      if (probe.testing) return res.status(409).json({ error: '请等待测速结束后导入订阅' });
      const result = await store.addSubscription(req.body?.input, req.body?.name);
      res.status(201).json(result);
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  app.delete('/api/subscriptions/:id', async (req, res) => {
    try {
      if (probe.testing) return res.status(409).json({ error: '请等待测速结束后移除订阅' });
      await store.removeSubscription(req.params.id);
      res.json({ message: '已移除订阅' });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  app.post('/api/test', (req, res) => {
    const scope = ['all', 'custom', 'pool'].includes(req.body?.scope) ? req.body.scope : 'active';
    if (scope === 'custom' && store.customRefreshing) return res.status(409).json({ error: '正在更新自定义订阅，请稍后测速' });
    if (scope === 'pool' && store.poolRefreshing) return res.status(409).json({ error: '正在更新 VPN 池，请稍后测速' });
    const requested = Array.isArray(req.body?.ids) ? new Set(req.body.ids) : null;
    const nodes = store.nodes(scope).filter(node => !requested || requested.has(node.id));
    try {
      probe.start(nodes, req.body?.target || 'all', req.body?.mode || 'quick');
      res.status(202).json({ message: '已开始测速', total: probe.progress.total });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post('/api/test/stop', (req, res) => {
    probe.stop();
    res.json({ message: '正在停止测速' });
  });

  app.get('/api/network', async (req, res) => {
    res.json(await getNetworkStatus());
  });

  app.post('/api/network', async (req, res) => {
    try {
      const name = req.body?.interfaceName;
      if (name !== null && typeof name !== 'string') throw new Error('请选择出口网卡');
      await setSelectedInterface(name);
      res.json(await getNetworkStatus());
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post('/api/export', (req, res) => {
    const format = req.body?.format || 'links';
    const scope = ['all', 'custom', 'pool'].includes(req.body?.scope) ? req.body.scope : 'active';
    const requested = Array.isArray(req.body?.ids) ? new Set(req.body.ids) : null;
    const nodes = store.nodes(scope).filter(node => !requested || requested.has(node.id));
    const result = buildExport(nodes, format);
    if (result.error) return res.status(400).json({ error: result.error });
    res.set('X-Export-Included', String(result.included));
    res.set('X-Export-Omitted', String(result.omitted));
    res.set('Content-Type', format === 'clash' ? 'application/yaml; charset=utf-8' : 'text/plain; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.content);
  });

  function sendSubscription(req, res) {
    if (!config.openSubscriptionToken) return res.sendStatus(404);
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const pathToken = typeof req.params.token === 'string' ? req.params.token : '';
    const supplied = [queryToken, pathToken].filter(Boolean);
    const authorized = supplied.some(token => tokensEqual(token, config.openSubscriptionToken));
    if (!authorized) return res.sendStatus(404);
    const requested = req.query.format === undefined ? config.openSubscriptionFormat : req.query.format;
    const format = typeof requested === 'string' ? requested : '';
    if (!SUBSCRIPTION_FORMATS.has(format)) return res.status(400).json({ error: '订阅链接仅支持 base64 或 links 格式' });
    const scope = ['all', 'custom', 'pool'].includes(req.query.scope) ? req.query.scope : 'active';
    const nodes = store.nodes(scope);
    const result = buildExport(nodes, format);
    if (result.error) return res.status(400).json({ error: result.error });
    res.set('X-Export-Included', String(result.included));
    res.set('X-Export-Omitted', String(result.omitted));
    res.set('Content-Type', format === 'clash' ? 'application/yaml; charset=utf-8' : 'text/plain; charset=utf-8');
    res.send(result.content);
  }

  app.get('/api/open/info', (req, res) => {
    const enabled = Boolean(config.openSubscriptionToken);
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.get('host');
    const endpoint = enabled && host ? `${protocol}://${host}/api/subscription/${encodeURIComponent(config.openSubscriptionToken)}` : null;
    res.json({
      enabled,
      format: SUBSCRIPTION_FORMATS.has(config.openSubscriptionFormat) ? config.openSubscriptionFormat : 'base64',
      formats: [...SUBSCRIPTION_FORMATS],
      endpoint,
    });
  });

  app.get('/api/subscription-url', (req, res) => {
    const enabled = Boolean(config.openSubscriptionToken);
    if (!enabled) return res.json({ enabled: false, url: null, message: '请设置 OPEN_SUBSCRIPTION_TOKEN 后重启服务' });
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.get('host');
    res.json({
      enabled: true,
      url: `${protocol}://${host}/api/subscription/${encodeURIComponent(config.openSubscriptionToken)}`,
      message: '可直接添加到 v2rayN 的订阅地址',
    });
  });

  app.get('/api/open/subscription', sendSubscription);
  app.get('/api/subscription/:token', sendSubscription);

  app.get('/api/pool/status', (req, res) => {
    res.json(store.poolStatus());
  });

  app.post('/api/pool/refresh', async (req, res) => {
    try {
      await store.refreshPool();
      res.json({ message: 'VPN 池已更新', count: store.poolNodes.length, lastRefresh: store.poolLastRefresh });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  // IP 库：CF 优选 IP（CIDR 采样）、反代 IP（DoH 解析）、优选 API。
  app.get('/api/ip-library', (req, res) => {
    res.json(library.status());
  });

  app.post('/api/ip-library/refresh', async (req, res) => {
    try {
      const status = await library.refresh({ force: true });
      res.json(status);
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.get('/api/ip-library/proxyips', (req, res) => {
    const region = typeof req.query.region === 'string' ? req.query.region : null;
    const limit = Number(req.query.limit) || 500;
    const items = library.proxyAddresses({ region, limit });
    res.json({ region: region || 'all', total: items.length, items });
  });

  // 节点工厂：用 IP 库派生入口变体，测速合格后晋升进 VPN 池。
  app.get('/api/factory/status', (req, res) => {
    res.json(factory.status());
  });

  app.post('/api/factory/enabled', async (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: '缺少 enabled 布尔值' });
    res.json(await factory.setEnabled(req.body.enabled));
  });

  app.post('/api/factory/run', (req, res) => {
    if (!factory.enabled) return res.status(409).json({ error: '节点工厂已关闭，请先开启自动填充' });
    if (factory.running || probe.testing) return res.status(409).json({ error: '已有测速或生成任务正在运行' });
    if (probe.probeAvailable === false) return res.status(409).json({ error: 'Mihomo 测速核心不可用，无法验证候选节点' });
    if (!factory.poolEnabled) return res.status(409).json({ error: 'VPN 池未启用，无法晋升节点' });
    if (store.poolNodes.length >= factory.targetPoolSize) {
      return res.status(409).json({ error: `VPN 池已满（${factory.targetPoolSize}），可调高目标或先清空工厂节点` });
    }
    res.status(202).json({ message: '已开始生成并测速' });
    void factory.run({ force: true });
  });

  app.post('/api/factory/purge', (req, res) => {
    const result = factory.purge();
    res.json({ message: result.removed ? `已移除 ${result.removed} 个工厂节点` : '没有工厂节点', removed: result.removed });
  });

  // 本地出口：把节点通过 Mihomo 暴露成 socks5:// 与 http:// 代理地址，可直接复制使用。
  app.get('/api/egress/status', (req, res) => {
    res.json(egress.status());
  });

  app.post('/api/egress/start', async (req, res) => {
    try {
      const scope = ['all', 'custom', 'pool', 'active'].includes(req.body?.scope) ? req.body.scope : 'active';
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
      const status = await egress.start({ scope, ids });
      if (status.error) return res.status(400).json({ error: status.error });
      res.json(status);
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post('/api/egress/stop', async (req, res) => {
    await egress.stop();
    res.json(egress.status());
  });

  // 本地出口的代理订阅：可直接复制给浏览器/curl/其他客户端。
  app.get('/api/egress/subscription', (req, res) => {
    const subscription = egress.subscription();
    if (!subscription) return res.status(409).json({ error: '本地出口尚未启动' });
    const format = req.query.format === 'base64' ? 'base64' : 'links';
    const content = format === 'base64' ? subscription.base64 : subscription.lines.join('\n');
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.send(content.endsWith('\n') ? content : `${content}\n`);
  });

  app.post('/api/cleanup-failed', async (req, res) => {
    try {
      const scope = ['all', 'custom', 'pool'].includes(req.body?.scope) ? req.body.scope : 'active';
      const result = await store.removeFailedNodes(scope);
      res.json({ message: result.removed ? `已删除 ${result.removed} 条失败节点` : '没有需要删除的失败节点', removed: result.removed });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  app.get('/api/internal/probe/:token', (req, res) => {
    const content = probe.feedFor(req.params.token);
    if (!content) return res.sendStatus(404);
    res.type('text/plain').send(content);
  });

  const dist = path.resolve(__dirname, '..', 'web', 'dist');
  app.use(express.static(dist));
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.sendStatus(404);
    res.sendFile(path.join(dist, 'index.html'), error => {
      if (error && !res.headersSent) res.status(503).send('页面未构建，请先运行 npm run build');
    });
  });

  await store.initializeCustom();
  if (config.vpnPoolUrl && !options.disableVpnPool) await store.initializePool();
  await initializeNetwork();
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, host, () => resolve(listener));
    listener.once('error', reject);
  });
  const actualPort = server.address()?.port ?? port;
  try {
    probe = new ProbeManager(store, actualPort);
    await probe.initialize();
  } catch (error) {
    await new Promise(resolve => server.close(resolve));
    throw error;
  }
  const apiHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const url = `http://${apiHost.includes(':') ? `[${apiHost}]` : apiHost}:${actualPort}`;
  library = options.ipLibrary || new IpLibrary({
    enabled: config.ipLibraryEnabled,
    ttlMs: config.ipLibraryRefreshMs,
    cfCidrUrl: config.cfCidrUrl,
    profile: config.cfCidrProfile,
    cidrMirrors: config.cfCidrMirrors,
    dohProviders: config.dohUrls,
    proxyDomains: config.proxyipDomains,
    preferredUrls: config.preferredIpUrls,
  });
  factory = options.factory || new NodeFactory({
    store,
    probe,
    library,
    options: {
      cacheFile: options.factoryCacheFile,
      targetPoolSize: config.mintTargetPoolSize,
      intervalMs: config.mintIntervalMs,
      perBase: config.mintPerBase,
      maxPerRun: config.mintMaxPerRun,
      scanLimit: config.mintScanLimit,
      promoteMinOk: config.mintPromoteMinOk,
      sourceName: config.mintSourceName,
      poolEnabled: Boolean(config.vpnPoolUrl) && !options.disableVpnPool,
      enabledDefault: config.mintEnabled && config.ipLibraryEnabled,
    },
  });
  if (typeof factory.initialize === 'function') await factory.initialize();
  egress = options.egress || new EgressManager({
    store,
    logger: console,
    options: { host: config.egressHost },
  });
  if (typeof egress.initialize === 'function') await egress.initialize();
  void store.initialize();
  const refreshTimer = setInterval(() => {
    void store.refresh();
    if (store.customSources.size && !probe.testing) void store.refreshCustom();
  }, 5 * 60 * 1000);
  refreshTimer.unref();

  // VPN 池闭环：定时拉取最新节点 -> 快速检测 -> 删除全失败节点，只保留可用节点。
  let lastPoolCheck = 0;
  let poolChecking = false;
  const poolEnabled = config.vpnPoolUrl && !options.disableVpnPool;
  if (poolEnabled && config.vpnPoolAutoClean) {
    probe.onComplete = async () => {
      if (!poolChecking) return;
      poolChecking = false;
      try {
        const result = await store.removeFailedNodes('pool');
        if (result.removed) console.log(`[VPN 池] 已清理 ${result.removed} 条不可用节点`);
      } catch (error) {
        console.error(`[VPN 池] 清理失败：${error.message}`);
      }
    };
  }
  const runPoolCheck = async () => {
    if (poolChecking || probe.testing) return;
    poolChecking = true;
    try {
      await store.refreshPool();
      const nodes = store.poolNodes;
      if (nodes.length) {
        probe.start(nodes, 'all', 'quick');
      } else {
        poolChecking = false;
      }
    } catch (error) {
      poolChecking = false;
      console.error(`[VPN 池] 检测失败：${error.message}`);
    }
  };
  const poolTimer = poolEnabled ? setInterval(() => {
    if (Date.now() - lastPoolCheck < config.vpnPoolCheckIntervalMs) return;
    lastPoolCheck = Date.now();
    void runPoolCheck();
  }, 60 * 1000) : null;
  poolTimer?.unref();
  // 启动时延迟执行一次，避免和首次订阅拉取竞争。
  const initialPoolTimer = poolEnabled ? setTimeout(() => {
    lastPoolCheck = Date.now();
    void runPoolCheck();
  }, 20 * 1000) : null;
  initialPoolTimer?.unref();

  // IP 库：启动后独立刷新，与订阅/池检测互不阻塞。
  let libraryTimer = null;
  let initialLibraryTimer = null;
  if (config.ipLibraryEnabled) {
    initialLibraryTimer = setTimeout(() => { void library.refresh(); }, 10 * 1000);
    initialLibraryTimer.unref();
    libraryTimer = setInterval(() => { void library.refresh(); }, config.ipLibraryRefreshMs);
    libraryTimer.unref();
  }

  // 节点工厂：池有缺口时定时补节点，测速合格后晋升进池。
  let factoryTimer = null;
  let initialFactoryTimer = null;
  const factoryScheduled = !options.disableFactory && config.mintEnabled && config.ipLibraryEnabled;
  const runFactoryCheck = async () => {
    if (factory.running || !factory.shouldRun().run) return;
    await factory.run();
  };
  if (factoryScheduled) {
    initialFactoryTimer = setTimeout(() => { void runFactoryCheck(); }, 45 * 1000);
    initialFactoryTimer.unref();
    factoryTimer = setInterval(() => { void runFactoryCheck(); }, 60 * 1000);
    factoryTimer.unref();
  }
  let closing;
  return {
    server,
    url,
    store,
    probe,
    factory,
    library,
    egress,
    close() {
      if (!closing) {
        clearInterval(refreshTimer);
        if (poolTimer) clearInterval(poolTimer);
        if (initialPoolTimer) clearTimeout(initialPoolTimer);
        if (libraryTimer) clearInterval(libraryTimer);
        if (initialLibraryTimer) clearTimeout(initialLibraryTimer);
        if (factoryTimer) clearInterval(factoryTimer);
        if (initialFactoryTimer) clearTimeout(initialFactoryTimer);
        probe.onComplete = null;
        store.close();
        closing = Promise.all([
          probe.close(),
          typeof egress?.close === 'function' ? egress.close() : Promise.resolve(),
          new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
          }),
        ]).then(() => undefined);
      }
      return closing;
    },
  };
}

module.exports = { startServer };

if (require.main === module) startServer().then(({ url }) => {
  console.log(`VPN node browser: ${url}`);
}).catch(error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`启动失败：${config.host}:${config.port} 端口已被占用，请设置 PORT 为其他端口后重试。`);
  } else if (error.code === 'EACCES') {
    console.error(`启动失败：无法监听 ${config.host}:${config.port}，端口可能被占用或被系统保留，请设置 PORT 为其他端口后重试。`);
    console.error(error);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});
