const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SourceStore } = require('./sources');
const { ProbeManager } = require('./probe');
const { startServer } = require('./index');

test('IP 库与节点工厂 API：状态、刷新、列表、开关、手动生成与清空', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-api-'));
  const initializeSources = SourceStore.prototype.initialize;
  const initializeProbe = ProbeManager.prototype.initialize;
  SourceStore.prototype.initialize = async function () {};
  ProbeManager.prototype.initialize = async function () { this.binary = 'test-stub'; };

  let refreshCalls = 0;
  let runCalls = 0;
  let purgeCalls = 0;
  const library = {
    snapshot: { at: new Date().toISOString() },
    status() {
      return {
        enabled: true,
        updatedAt: new Date().toISOString(),
        entry: { ranges: 2, source: 'stub', error: null },
        proxy: { domains: 1, total: 2, regions: [{ domain: 'proxyip.hk.test', region: 'hk', count: 2, error: null }], error: null },
        preferred: { sources: 0, count: 0, error: null },
      };
    },
    async refresh() { refreshCalls += 1; return this.status(); },
    proxyAddresses({ region, limit }) {
      const items = [
        { ip: '104.16.1.1', port: 443, region: 'global', domain: 'proxyip.test' },
        { ip: '104.16.1.2', port: 443, region: 'hk', domain: 'proxyip.hk.test' },
      ].filter(item => !region || region === 'all' || item.region === region);
      return items.slice(0, Number(limit) || 500);
    },
  };
  const factory = {
    enabled: true,
    running: false,
    poolEnabled: true,
    targetPoolSize: 10,
    async initialize() {},
    status() {
      return {
        enabled: this.enabled,
        running: this.running,
        sourceName: '优选IP工厂',
        targetSize: this.targetPoolSize,
        poolCount: 0,
        derivedCount: 0,
        intervalMs: 600000,
        lastRun: null,
        last: null,
        totals: { minted: 0, promoted: 0 },
        error: null,
        reason: 'ready',
        library: library.status(),
      };
    },
    async setEnabled(value) { this.enabled = value; return this.status(); },
    shouldRun() { return { run: true, reason: 'ready' }; },
    async run() { runCalls += 1; return { reason: 'done' }; },
    purge() { purgeCalls += 1; return { removed: 0 }; },
  };

  let instance;
  try {
    instance = await startServer({
      host: '127.0.0.1',
      port: 0,
      customCacheFile: path.join(directory, 'subscriptions.json'),
      poolCacheFile: path.join(directory, 'vpn-pool.json'),
      factoryCacheFile: path.join(directory, 'factory.json'),
      disableVpnPool: true,
      disableFactory: true,
      ipLibrary: library,
      factory,
    });
    const api = async (endpoint, method = 'GET', body) => {
      const response = await fetch(`${instance.url}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    };

    const libraryStatus = await api('/api/ip-library');
    assert.equal(libraryStatus.status, 200);
    assert.equal(libraryStatus.data.entry.ranges, 2);
    assert.equal(libraryStatus.data.proxy.total, 2);

    assert.equal((await api('/api/ip-library/refresh', 'POST')).status, 200);
    assert.equal(refreshCalls, 1);

    const proxyips = await api('/api/ip-library/proxyips?region=hk&limit=1');
    assert.equal(proxyips.status, 200);
    assert.equal(proxyips.data.region, 'hk');
    assert.equal(proxyips.data.total, 1);
    assert.equal(proxyips.data.items[0].region, 'hk');

    const status = await api('/api/factory/status');
    assert.equal(status.status, 200);
    assert.equal(status.data.enabled, true);
    assert.equal(status.data.targetSize, 10);

    assert.equal((await api('/api/factory/enabled', 'POST', {})).status, 400);
    const disabled = await api('/api/factory/enabled', 'POST', { enabled: false });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.data.enabled, false);
    assert.equal((await api('/api/factory/run', 'POST')).status, 409);
    await api('/api/factory/enabled', 'POST', { enabled: true });

    const run = await api('/api/factory/run', 'POST');
    assert.equal(run.status, 202);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(runCalls, 1);

    factory.running = true;
    assert.equal((await api('/api/factory/run', 'POST')).status, 409);
    factory.running = false;
    factory.poolEnabled = false;
    assert.equal((await api('/api/factory/run', 'POST')).status, 409);
    factory.poolEnabled = true;
    factory.targetPoolSize = 0;
    assert.equal((await api('/api/factory/run', 'POST')).status, 409);
    factory.targetPoolSize = 10;

    const purge = await api('/api/factory/purge', 'POST');
    assert.equal(purge.status, 200);
    assert.equal(purgeCalls, 1);

    const overall = await api('/api/status');
    assert.equal(overall.data.factoryEnabled, true);
    assert.equal(overall.data.factoryRunning, false);
    assert.equal(overall.data.ipLibraryReady, true);

    // 本地出口：状态 / 启动 / 订阅 / 停止
    const egressBefore = await api('/api/egress/status');
    assert.equal(egressBefore.status, 200);
    assert.equal(egressBefore.data.running, false);

    const egressStart = await api('/api/egress/start', 'POST', { scope: 'active' });
    assert.equal(egressStart.status, 400, '没有节点时应返回明确错误');

    const egressSubscription = await fetch(`${instance.url}/api/egress/subscription`);
    assert.equal(egressSubscription.status, 409, '未启动时订阅接口应返回 409');

    const egressStop = await api('/api/egress/stop', 'POST');
    assert.equal(egressStop.status, 200);
    assert.equal(egressStop.data.running, false);
  } finally {
    await instance?.close();
    SourceStore.prototype.initialize = initializeSources;
    ProbeManager.prototype.initialize = initializeProbe;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
