const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { SourceStore } = require('./sources');
const { NodeFactory } = require('./factory');

const TARGETS = ['google', 'telegram', 'cloudflare'];
const BASE_LINK = 'vless://11111111-2222-4333-8444-555555555555@base-node.workers.dev:443?encryption=none&security=tls&sni=base-node.workers.dev&type=ws&host=base-node.workers.dev&path=%2Fws#US';

function baseNode() {
  return {
    id: 'base-node',
    name: 'US Worker',
    protocol: 'vless',
    host: 'base-node.workers.dev',
    port: 443,
    link: BASE_LINK,
    tests: {},
  };
}

function stubLibrary(ips = []) {
  let index = 0;
  return {
    ensureFresh: async () => ({}),
    status: () => ({ entry: { ranges: 1 }, proxy: { total: 0 } }),
    isCloudflareIP: () => true,
    entryAddresses: count => {
      const result = [];
      for (let offset = 0; offset < count; offset += 1) {
        const ip = ips[index % ips.length] || `104.17.1.${(index % 200) + 1}`;
        index += 1;
        result.push({ ip, port: 443 });
      }
      return result;
    },
  };
}

function stubProbe(status = 'ok') {
  return {
    testing: false,
    probeAvailable: true,
    nodes: null,
    start(nodes) {
      this.nodes = nodes;
      this.testing = true;
    },
    async waitForCompletion() {
      for (const node of this.nodes || []) {
        for (const target of TARGETS) node.tests[target] = { status, latency: status === 'ok' ? 20 : null };
      }
      this.testing = false;
    },
  };
}

async function withStore(callback) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-run-'));
  const store = new SourceStore({
    customCacheFile: path.join(directory, 'subscriptions.json'),
    poolCacheFile: path.join(directory, 'vpn-pool.json'),
  });
  store.savePool = async () => {};
  store.activeNodes = [baseNode()];
  store.nodeById.set('base-node', store.activeNodes[0]);
  try {
    return await callback({ store, directory, factory: (options = {}) => new NodeFactory({
      store,
      probe: options.probe || stubProbe(),
      library: options.library || stubLibrary(['104.17.1.1', '104.17.1.2', '104.17.1.3', '104.17.1.4']),
      options: {
        cacheFile: path.join(directory, 'factory.json'),
        targetPoolSize: options.targetPoolSize ?? 10,
        perBase: options.perBase ?? 2,
        maxPerRun: options.maxPerRun ?? 4,
        intervalMs: options.intervalMs ?? 0,
        promoteMinOk: 1,
        poolEnabled: options.poolEnabled ?? true,
        enabledDefault: true,
        sourceName: '优选IP工厂',
      },
      now: options.now,
    }) });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('生成→测速→晋升：派生节点进入 VPN 池并保留来源与父节点', async () => {
  await withStore(async ({ store, factory }) => {
    const nodeFactory = factory();
    const result = await nodeFactory.run();
    assert.equal(result.reason, 'done');
    assert.equal(result.minted, 2);
    assert.equal(result.promoted, 2);
    assert.equal(store.poolNodes.length, 2);
    assert.deepEqual(store.candidateNodes, []);
    for (const node of store.poolNodes) {
      assert.equal(node.derived, true);
      assert.equal(node.parentId, 'base-node');
      assert.equal(node.source, '优选IP工厂');
      assert.equal(node.tests.google.status, 'ok');
      assert.ok(store.nodeById.get(node.id));
      assert.match(node.name, /优选/);
    }
    assert.equal(nodeFactory.status().derivedCount, 2);
    assert.equal(nodeFactory.status().totals.minted, 2);
    assert.equal(nodeFactory.status().totals.promoted, 2);
  });
});

test('测速失败不晋升；重复候选被账本去重；force 可绕过间隔', async () => {
  await withStore(async ({ store, factory }) => {
    const failing = factory({ probe: stubProbe('failed') });
    const first = await failing.run();
    assert.equal(first.reason, 'done');
    assert.equal(first.promoted, 0);
    assert.equal(store.poolNodes.length, 0);
    assert.ok(failing.seen.size >= 2);

    // 同一 IP 再次出现时命中账本，不再生成候选。
    const single = factory({
      library: stubLibrary(['104.17.1.1']),
      perBase: 1,
      maxPerRun: 1,
    });
    await single.run();
    const empty = await single.run();
    assert.equal(empty.reason, 'no-candidates');

    const interval = factory({ intervalMs: 60_000 });
    interval.lastRunMs = interval.now();
    assert.equal((await interval.run()).reason, 'interval');
    const forced = await interval.run({ force: true });
    assert.equal(forced.reason, 'done');
  });
});

test('刷新订阅保留派生节点；失败清理与清空工厂节点', async () => {
  await withStore(async ({ store, factory }) => {
    const nodeFactory = factory();
    await nodeFactory.run();
    assert.equal(store.poolNodes.length, 2);

    const fresh = { id: 'fresh-node', name: 'Fresh', host: 'fresh.example.com', port: 443, tests: {} };
    const merged = store.mergeRefreshedPool([fresh]);
    assert.deepEqual(merged.map(node => node.id).sort(), ['fresh-node', store.poolNodes[0].id, store.poolNodes[1].id].sort());

    for (const node of store.poolNodes) {
      node.tests = { google: { status: 'failed' }, telegram: { status: 'timeout' }, cloudflare: { status: 'error' } };
    }
    const cleanup = await store.removeFailedNodes('pool');
    assert.equal(cleanup.removed, 2);
    assert.equal(store.poolNodes.length, 0);

    await nodeFactory.run({ force: true });
    const derivedCount = store.poolNodes.filter(node => node.derived).length;
    assert.ok(derivedCount > 0);
    const purged = nodeFactory.purge();
    assert.equal(purged.removed, derivedCount);
    assert.equal(store.poolNodes.filter(node => node.derived).length, 0);
  });
});

test('池已满、池关闭、测速忙碌时跳过执行', async () => {
  await withStore(async ({ store, factory }) => {
    const full = factory({ targetPoolSize: 1 });
    store.poolNodes = [{ id: 'existing', host: 'x', tests: {} }];
    assert.equal((await full.run()).reason, 'pool-full');

    const disabledPool = factory({ poolEnabled: false });
    assert.equal((await disabledPool.run()).reason, 'pool-disabled');

    const busyProbe = stubProbe();
    busyProbe.testing = true;
    const busy = factory({ probe: busyProbe });
    assert.equal((await busy.run()).reason, 'probe-busy');
  });
});
