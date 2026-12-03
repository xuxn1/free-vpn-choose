const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { NodeFactory, describeNode, preEligible, buildVariant } = require('./factory');

const VLESS_LINK = 'vless://11111111-2222-4333-8444-555555555555@base-node.workers.dev:443?encryption=none&security=tls&sni=base-node.workers.dev&type=ws&host=base-node.workers.dev&path=%2Fws%3Fed%3D2560#US%20Worker';

function fakeStore() {
  return { poolNodes: [], customNodes: [], activeNodes: [], nodeById: new Map() };
}

function fakeFactory(overrides = {}) {
  const store = overrides.store || fakeStore();
  return new NodeFactory({
    store,
    probe: overrides.probe || { testing: false, probeAvailable: true },
    library: overrides.library || { ensureFresh: async () => {}, status: () => ({}), entryAddresses: () => [] },
    options: {
      poolEnabled: true,
      intervalMs: 0,
      enabledDefault: false,
      cacheFile: overrides.cacheFile || path.join(os.tmpdir(), `factory-unit-${crypto.randomUUID()}.json`),
      ...overrides.options,
    },
    now: overrides.now || (() => 1_700_000_000_000),
  });
}

test('describeNode 与 preEligible 识别可用于入口变体的 CF 节点', () => {
  const vless = describeNode({ link: VLESS_LINK });
  assert.equal(vless.protocol, 'vless');
  assert.equal(vless.host, 'base-node.workers.dev');
  assert.equal(vless.sni, 'base-node.workers.dev');
  assert.equal(vless.network, 'ws');
  assert.equal(vless.tls, true);
  assert.equal(preEligible(vless), true);

  const trojan = describeNode({ link: 'trojan://pass@x.example.com:443?security=tls&sni=x.example.com&type=ws&path=%2F' });
  assert.equal(trojan.tls, true);
  assert.equal(preEligible(trojan), true);

  const vmess = describeNode({
    link: `vmess://${Buffer.from(JSON.stringify({ add: 'v.example.com', port: 443, id: 'uuid', net: 'ws', tls: 'tls', sni: 'v.example.com', ps: 'V' })).toString('base64')}`,
  });
  assert.equal(vmess.protocol, 'vmess');
  assert.equal(vmess.tls, true);
  assert.equal(preEligible(vmess), true);

  const clash = describeNode({
    clashProxy: {
      type: 'vless', server: 'c.workers.dev', port: 443, uuid: 'uuid', tls: true,
      servername: 'c.workers.dev', network: 'ws', 'ws-opts': { path: '/', headers: { Host: 'c.workers.dev' } },
    },
  });
  assert.equal(clash.protocol, 'vless');
  assert.equal(preEligible(clash), true);

  assert.equal(preEligible(describeNode({ link: 'ss://YWVzLTEyOC1nY206cGFzcw@1.2.3.4:8388#SS' })), false);
  assert.equal(preEligible(describeNode({ link: 'vless://u@1.2.3.4:443?encryption=none&security=tls&type=ws#IP' })), false, 'IP 且无 SNI 必须跳过');
  assert.equal(preEligible(describeNode({ link: 'vless://u@x.com:443?encryption=none&security=none&type=ws#NoTLS' })), false);
  assert.equal(preEligible(describeNode({ link: 'vless://u@x.com:443?encryption=none&security=tls&type=tcp#TCP' })), false);
  assert.equal(preEligible(describeNode({ link: 'trojan://@x.com:443?security=tls&type=ws' })), false, '缺少凭据必须跳过');
});

test('buildVariant 只替换入口地址并保持 SNI/Host/Path/UUID', () => {
  const base = { id: 'base-1', name: 'US Worker', host: 'base-node.workers.dev', port: 443, link: VLESS_LINK, tests: {} };
  const desc = describeNode(base);
  const variant = buildVariant(base, desc, '104.17.9.9', 8443, '优选IP工厂');
  assert.equal(variant.derived, true);
  assert.equal(variant.parentId, 'base-1');
  assert.equal(variant.source, '优选IP工厂');
  assert.equal(variant.host, '104.17.9.9');
  assert.equal(variant.port, 8443);
  assert.equal(variant.id, crypto.createHash('sha256').update(variant.link).digest('hex'));
  const url = new URL(variant.link);
  assert.equal(url.hostname, '104.17.9.9');
  assert.equal(url.port, '8443');
  assert.equal(url.username, '11111111-2222-4333-8444-555555555555');
  assert.equal(url.searchParams.get('sni'), 'base-node.workers.dev');
  assert.equal(url.searchParams.get('host'), 'base-node.workers.dev');
  assert.equal(url.searchParams.get('path'), '/ws?ed=2560');
  assert.match(variant.name, /优选 104\.17\.9\.9:8443/);

  const vmessBase = {
    id: 'base-2', name: 'V', host: 'v.example.com', port: 443,
    link: `vmess://${Buffer.from(JSON.stringify({ add: 'v.example.com', port: 443, id: 'uuid-2', net: 'ws', tls: 'tls', sni: 'v.example.com', ps: 'V' })).toString('base64')}`,
    tests: {},
  };
  const vmessVariant = buildVariant(vmessBase, describeNode(vmessBase), '172.67.1.2', 2053, '工厂');
  const data = JSON.parse(Buffer.from(vmessVariant.link.slice(8), 'base64').toString('utf8'));
  assert.equal(data.add, '172.67.1.2');
  assert.equal(data.port, 2053);
  assert.equal(data.sni, 'v.example.com');
  assert.match(data.ps, /优选/);

  const clashBase = {
    id: 'base-3', name: 'C', host: 'c.workers.dev', port: 443, link: null,
    clashProxy: { name: 'C', type: 'vless', server: 'c.workers.dev', port: 443, uuid: 'uuid-3', tls: true, servername: 'c.workers.dev', network: 'ws', 'ws-opts': { path: '/', headers: { Host: 'c.workers.dev' } } },
    tests: {},
  };
  const clashVariant = buildVariant(clashBase, describeNode(clashBase), '104.16.2.2', 2087, '工厂');
  assert.equal(clashVariant.link, null);
  assert.equal(clashVariant.clashProxy.server, '104.16.2.2');
  assert.equal(clashVariant.clashProxy.port, 2087);
  assert.equal(clashVariant.clashProxy.servername, 'c.workers.dev');
  assert.equal(clashVariant.clashProxy['ws-opts'].headers.Host, 'c.workers.dev');
  assert.match(clashVariant.id, /^[a-f0-9]{64}$/);
});

test('工厂状态机：禁用/忙碌/池关闭/池满/间隔', () => {
  const store = fakeStore();
  const factory = fakeFactory({ store });
  assert.deepEqual(factory.shouldRun(), { run: false, reason: 'disabled' });

  factory.enabled = true;
  factory.running = true;
  assert.deepEqual(factory.shouldRun(), { run: false, reason: 'running' });

  factory.running = false;
  factory.probe.testing = true;
  assert.deepEqual(factory.shouldRun(), { run: false, reason: 'probe-busy' });

  factory.probe.testing = false;
  factory.probe.probeAvailable = false;
  assert.deepEqual(factory.shouldRun(), { run: false, reason: 'probe-unavailable' });

  factory.probe.probeAvailable = true;
  factory.poolEnabled = false;
  assert.deepEqual(factory.shouldRun(), { run: false, reason: 'pool-disabled' });

  factory.poolEnabled = true;
  factory.targetPoolSize = 1;
  store.poolNodes = [{ id: 'a', host: 'x', tests: {} }];
  assert.deepEqual(factory.shouldRun(), { run: false, reason: 'pool-full' });

  store.poolNodes = [];
  factory.lastRunMs = factory.now() - 10;
  factory.intervalMs = 60_000;
  assert.deepEqual(factory.shouldRun(), { run: false, reason: 'interval' });

  factory.lastRunMs = factory.now() - 120_000;
  assert.deepEqual(factory.shouldRun(), { run: true, reason: 'ready' });
});

test('启用状态与账本持久化、账本过期修剪', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-state-'));
  try {
    const cacheFile = path.join(directory, 'factory.json');
    const store = fakeStore();
    const factory = new NodeFactory({
      store,
      probe: { testing: false, probeAvailable: true },
      library: { ensureFresh: async () => {}, status: () => ({}), entryAddresses: () => [] },
      options: { cacheFile, poolEnabled: true, enabledDefault: true, intervalMs: 0 },
      now: () => Date.now(),
    });
    await factory.setEnabled(false);
    const persisted = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
    assert.equal(persisted.enabled, false);

    factory.seen.set('old', new Date(Date.now() - 8 * 24 * 3600e3).toISOString());
    factory.seen.set('new', new Date().toISOString());
    factory.pruneSeen();
    assert.equal(factory.seen.has('old'), false);
    assert.equal(factory.seen.has('new'), true);

    const reloaded = new NodeFactory({
      store,
      probe: { testing: false, probeAvailable: true },
      library: { ensureFresh: async () => {}, status: () => ({}), entryAddresses: () => [] },
      options: { cacheFile, poolEnabled: true, enabledDefault: true, intervalMs: 0 },
    });
    await reloaded.initialize();
    assert.equal(reloaded.enabled, false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
