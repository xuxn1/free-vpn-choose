const path = require('node:path');
const express = require('express');
const compression = require('compression');
const config = require('../config');
const { SourceStore } = require('./sources');
const { ProbeManager } = require('./probe');
const { exportClash } = require('./links');
const { initializeNetwork, getNetworkStatus, setSelectedInterface } = require('./network');

async function startServer(options = {}) {
  const host = options.host ?? config.host;
  const port = options.port ?? config.port;
  const app = express();
  const store = new SourceStore({ customCacheFile: options.customCacheFile });
  let probe;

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
    const scope = ['all', 'custom'].includes(req.query.scope) ? req.query.scope : 'active';
    res.json({
      nodes: store.nodes(scope),
      updatedAt: scope === 'custom' ? store.customLastRefresh : store.lastRefresh,
      sourceCount: scope === 'custom' ? store.customSources.size : scope === 'all' ? store.sourceCount : store.activeSources.size,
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
    const scope = ['all', 'custom'].includes(req.body?.scope) ? req.body.scope : 'active';
    if (scope === 'custom' && store.customRefreshing) return res.status(409).json({ error: '正在更新自定义订阅，请稍后测速' });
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
    const scope = ['all', 'custom'].includes(req.body?.scope) ? req.body.scope : 'active';
    const requested = Array.isArray(req.body?.ids) ? new Set(req.body.ids) : null;
    const nodes = store.nodes(scope).filter(node => !requested || requested.has(node.id));
    let content;
    let filename;
    if (format === 'links' || format === 'base64') {
      const links = nodes.map(node => node.link).filter(Boolean);
      if (!links.length) return res.status(400).json({ error: '所选节点没有可导出的链接，请选择 Clash YAML 格式' });
      content = `${links.join('\n')}\n`;
      if (format === 'base64') content = Buffer.from(content, 'utf8').toString('base64');
      filename = format === 'links' ? 'v2rayn-links.txt' : 'v2rayn-subscription.txt';
      res.set('X-Export-Included', String(links.length));
      res.set('X-Export-Omitted', String(nodes.length - links.length));
    } else if (format === 'clash') {
      const result = exportClash(nodes);
      content = result.content;
      filename = 'mihomo.yaml';
      res.set('X-Export-Included', String(result.included));
      res.set('X-Export-Omitted', String(result.omitted));
    } else {
      return res.status(400).json({ error: '未知导出格式' });
    }
    res.set('Content-Type', format === 'clash' ? 'application/yaml; charset=utf-8' : 'text/plain; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(content);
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
  await initializeNetwork();
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, host, () => resolve(listener));
    listener.once('error', reject);
  });
  try {
    probe = new ProbeManager(store, server.address().port);
    await probe.initialize();
  } catch (error) {
    await new Promise(resolve => server.close(resolve));
    throw error;
  }
  const apiHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const url = `http://${apiHost.includes(':') ? `[${apiHost}]` : apiHost}:${server.address().port}`;
  void store.initialize();
  const refreshTimer = setInterval(() => {
    void store.refresh();
    if (store.customSources.size && !probe.testing) void store.refreshCustom();
  }, 5 * 60 * 1000);
  refreshTimer.unref();
  let closing;
  return {
    server,
    url,
    close() {
      if (!closing) {
        clearInterval(refreshTimer);
        store.close();
        closing = Promise.all([
          probe.close(),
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
