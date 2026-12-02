const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

// 在加载 config/sources 之前固定 VPN 池配置：测试不读取真实外网订阅，
// 也不受运行环境中 VPN_POOL_* 变量的影响。
const originalEnv = {
  VPN_POOL_URL: process.env.VPN_POOL_URL,
  VPN_POOL_NAME: process.env.VPN_POOL_NAME,
  VPN_POOL_CHECK_INTERVAL_MS: process.env.VPN_POOL_CHECK_INTERVAL_MS,
  VPN_POOL_AUTO_CLEAN: process.env.VPN_POOL_AUTO_CLEAN,
};
process.env.VPN_POOL_URL = 'http://127.0.0.1:9/vpn-pool.txt';
process.env.VPN_POOL_NAME = '测试池';
process.env.VPN_POOL_CHECK_INTERVAL_MS = '60000';
process.env.VPN_POOL_AUTO_CLEAN = '0';

const YAML = require('yaml');
const { SourceStore } = require('./sources');
const { ProbeManager } = require('./probe');
const { parseSubscription } = require('./subscriptions');
const { startServer } = require('./index');

test.after(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const MAIN_LINK = 'trojan://main@127.0.0.1:1000#MainNode';
const POOL_A = 'trojan://pool-a@127.0.0.1:2001#PoolA';
const POOL_B = 'vless://11111111-2222-3333-4444-555555555555@127.0.0.1:2002?encryption=none&security=tls&type=ws#PoolB';
const POOL_C = 'trojan://pool-c@127.0.0.1:2003#PoolC';
const POOL_BAD = 'trojan://pool-bad@127.0.0.1:2004#PoolBad';
const POOL_LAST_REFRESH = '2026-01-02T03:04:05.000Z';

function poolDefinitions(...links) {
  return parseSubscription(links.join('\n'), '测试池');
}

// 用内存桩替代网络与磁盘：池节点由 initializePool/refreshPool 直接注入，
// 缓存写入、订阅拉取、Mihomo 测速都不触碰外网和项目目录。
async function withPoolServer(options, callback) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vpn-pool-api-test-'));
  const originals = {
    initialize: SourceStore.prototype.initialize,
    initializePool: SourceStore.prototype.initializePool,
    refreshPool: SourceStore.prototype.refreshPool,
    savePool: SourceStore.prototype.savePool,
    probeInitialize: ProbeManager.prototype.initialize,
    runBatch: ProbeManager.prototype.runBatch,
  };
  let instance;
  try {
    SourceStore.prototype.savePool = async function () {};
    SourceStore.prototype.initialize = async function () {
      this.activeSources.set('main.txt', [MAIN_LINK]);
      this.rebuild();
    };
    SourceStore.prototype.initializePool = async function () {
      this.rebuildPool(options.poolDefinitions, false);
      this.poolLastRefresh = options.poolLastRefresh ?? POOL_LAST_REFRESH;
    };
    SourceStore.prototype.refreshPool = async function () {
      this.rebuildPool(options.refreshDefinitions ?? options.poolDefinitions, false);
      this.poolLastRefresh = new Date().toISOString();
      this.poolError = null;
    };
    ProbeManager.prototype.initialize = async function () { this.binary = 'test-stub'; };
    ProbeManager.prototype.runBatch = options.runBatch ?? async function (nodes, targets) {
      for (const node of nodes) {
        for (const target of targets) {
          this.setResult(node.id, target, { status: 'ok', latency: 25, checkedAt: new Date().toISOString() });
          this.progress.done += 1;
        }
      }
    };
    instance = await startServer({
      host: '127.0.0.1',
      port: 0,
      customCacheFile: path.join(directory, 'subscriptions.json'),
      disableVpnPool: false,
    });
    return await callback(instance);
  } finally {
    await instance?.close();
    SourceStore.prototype.initialize = originals.initialize;
    SourceStore.prototype.initializePool = originals.initializePool;
    SourceStore.prototype.refreshPool = originals.refreshPool;
    SourceStore.prototype.savePool = originals.savePool;
    ProbeManager.prototype.initialize = originals.probeInitialize;
    ProbeManager.prototype.runBatch = originals.runBatch;
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('vpn-pool-api-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function api(instance, endpoint, method = 'GET', body) {
  const response = await fetch(`${instance.url}${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

test('GET /api/pool/status 返回完整池状态，scope=pool 与主订阅隔离', async () => {
  await withPoolServer({ poolDefinitions: poolDefinitions(POOL_A, POOL_B) }, async instance => {
    const status = (await api(instance, '/api/pool/status')).data;
    assert.equal(status.enabled, true);
    assert.equal(status.url, 'http://127.0.0.1:9/vpn-pool.txt');
    assert.equal(status.name, '测试池');
    assert.equal(status.nodeCount, 2);
    assert.equal(status.lastRefresh, POOL_LAST_REFRESH);
    assert.equal(status.error, null);
    assert.equal(status.refreshing, false);
    assert.equal(status.autoClean, false);
    assert.equal(status.checkIntervalMs, 60000);

    const pool = (await api(instance, '/api/nodes?scope=pool')).data;
    assert.deepEqual(pool.nodes.map(node => node.name).sort(), ['PoolA', 'PoolB']);
    assert.ok(pool.nodes.every(node => node.source === '测试池'), '池节点来源应为池名称');
    assert.equal(pool.updatedAt, POOL_LAST_REFRESH);
    assert.equal(pool.sourceCount, 1);

    const active = (await api(instance, '/api/nodes?scope=active')).data;
    assert.deepEqual(active.nodes.map(node => node.name), ['MainNode']);
    assert.ok(!pool.nodes.some(node => node.name === 'MainNode'), '池不应包含主订阅节点');
    assert.ok(!active.nodes.some(node => node.id === pool.nodes[0].id), '主订阅不应包含池节点');

    const poolStatusInStatus = (await api(instance, '/api/status')).data;
    assert.equal(poolStatusInStatus.vpnPoolEnabled, true);
    assert.equal(poolStatusInStatus.vpnPoolNodeCount, 2);
    assert.equal(poolStatusInStatus.vpnPoolLastRefresh, POOL_LAST_REFRESH);
    assert.equal(poolStatusInStatus.vpnPoolRefreshing, false);
  });
});

test('POST /api/pool/refresh 用桩数据更新池节点', async () => {
  const initial = poolDefinitions(POOL_A, POOL_B);
  const refreshed = poolDefinitions(POOL_A, POOL_B, POOL_C);
  await withPoolServer({ poolDefinitions: initial, refreshDefinitions: refreshed }, async instance => {
    assert.equal((await api(instance, '/api/pool/status')).data.nodeCount, 2);

    const response = await api(instance, '/api/pool/refresh', 'POST', {});
    assert.equal(response.status, 200);
    assert.match(response.data.message, /已更新/);
    assert.equal(response.data.count, 3);
    assert.ok(response.data.lastRefresh, '刷新后应记录 lastRefresh');

    const status = (await api(instance, '/api/pool/status')).data;
    assert.equal(status.nodeCount, 3);
    assert.equal(status.lastRefresh, response.data.lastRefresh);
    assert.equal(status.error, null);
    assert.equal(status.refreshing, false);

    const pool = (await api(instance, '/api/nodes?scope=pool')).data;
    assert.deepEqual(pool.nodes.map(node => node.name).sort(), ['PoolA', 'PoolB', 'PoolC']);
    assert.equal(pool.updatedAt, response.data.lastRefresh);
    // 刷新只影响池，主订阅节点保持不变。
    assert.equal((await api(instance, '/api/nodes?scope=active')).data.nodes.length, 1);
  });
});

test('POST /api/test、/api/export 与 /api/cleanup-failed 支持 scope=pool', async () => {
  const definitions = poolDefinitions(POOL_A, POOL_B, POOL_BAD);
  let resolveBatch;
  const batchDone = new Promise(resolve => { resolveBatch = resolve; });
  const runBatch = async function (nodes, targets) {
    for (const node of nodes) {
      for (const target of targets) {
        const failed = node.name === 'PoolBad';
        this.setResult(node.id, target, failed
          ? { status: 'failed', latency: null, checkedAt: new Date().toISOString() }
          : { status: 'ok', latency: 25, checkedAt: new Date().toISOString() });
        this.progress.done += 1;
      }
    }
    resolveBatch({ ids: nodes.map(node => node.id), targets });
  };

  await withPoolServer({ poolDefinitions: definitions, runBatch }, async instance => {
    const poolBefore = (await api(instance, '/api/nodes?scope=pool')).data.nodes;
    const mainBefore = (await api(instance, '/api/nodes?scope=active')).data.nodes;
    assert.equal(poolBefore.length, 3);

    const started = await api(instance, '/api/test', 'POST', { scope: 'pool', target: 'all' });
    assert.equal(started.status, 202);
    assert.equal(started.data.total, 9, '3 个池节点 × 3 个目标站点');
    const batch = await batchDone;
    assert.deepEqual(batch.targets, ['google', 'telegram', 'cloudflare']);
    assert.deepEqual([...batch.ids].sort(), poolBefore.map(node => node.id).sort());
    assert.ok(!batch.ids.includes(mainBefore[0].id), '池测速不应测主订阅节点');

    const tested = (await api(instance, '/api/nodes?scope=pool')).data.nodes;
    const bad = tested.find(node => node.name === 'PoolBad');
    assert.ok(['google', 'telegram', 'cloudflare'].every(target => bad.tests[target].status === 'failed'));
    const good = tested.find(node => node.name === 'PoolA');
    assert.ok(Object.values(good.tests).every(result => result.latency === 25));

    const linksResponse = await fetch(`${instance.url}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'pool', format: 'links' }),
    });
    assert.equal(linksResponse.status, 200);
    assert.equal(linksResponse.headers.get('X-Export-Included'), '3');
    const links = await linksResponse.text();
    for (const link of [POOL_A, POOL_B, POOL_BAD]) assert.ok(links.includes(link));
    assert.ok(!links.includes(MAIN_LINK), '导出池不应包含主订阅节点');

    const clashResponse = await fetch(`${instance.url}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'pool', format: 'clash' }),
    });
    assert.equal(clashResponse.status, 200);
    assert.equal(clashResponse.headers.get('X-Export-Included'), '3');
    const proxies = YAML.parse(await clashResponse.text()).proxies;
    assert.deepEqual(proxies.map(proxy => proxy.name).sort(), ['PoolA', 'PoolB', 'PoolBad']);

    const cleaned = await api(instance, '/api/cleanup-failed', 'POST', { scope: 'pool' });
    assert.equal(cleaned.status, 200);
    assert.equal(cleaned.data.removed, 1);
    assert.match(cleaned.data.message, /已删除 1 条失败节点/);

    const poolAfter = (await api(instance, '/api/nodes?scope=pool')).data.nodes;
    assert.deepEqual(poolAfter.map(node => node.name).sort(), ['PoolA', 'PoolB']);
    assert.equal((await api(instance, '/api/pool/status')).data.nodeCount, 2);
    assert.equal((await api(instance, '/api/cleanup-failed', 'POST', { scope: 'pool' })).data.removed, 0);
    // 池清理不影响主订阅节点。
    assert.equal((await api(instance, '/api/nodes?scope=active')).data.nodes.length, 1);
  });
});
