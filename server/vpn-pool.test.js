const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SourceStore } = require('./sources');

async function withStore(callback) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vpn-pool-test-'));
  try {
    const store = new SourceStore({
      customCacheFile: path.join(directory, 'subscriptions.json'),
      poolCacheFile: path.join(directory, 'vpn-pool.json'),
    });
    store.savePool = async function () {};
    return await callback(store);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('VPN 池解析 Base64 订阅、去重、scope 查询与失败清理', async () => {
  await withStore(async store => {
    const okLink = 'trojan://ok@127.0.0.1:443#OK';
    const badLink = 'trojan://bad@127.0.0.1:443#Bad';
    const encoded = Buffer.from(`${okLink}\n${badLink}\n${okLink}\n`, 'utf8').toString('base64');
    const { parseSubscription } = require('./subscriptions');
    const definitions = parseSubscription(encoded, 'VPN 池');
    assert.equal(definitions.length, 2, '重复节点必须被清洗去重');

    store.rebuildPool(definitions, false);
    assert.equal(store.nodes('pool').length, 2);
    assert.ok(store.poolStatus().name, '池状态应有名称');

    const bad = store.nodes('pool').find(node => node.name === 'Bad');
    bad.tests = Object.fromEntries(['google', 'telegram', 'cloudflare'].map(target => [target, { status: 'failed', latency: null }]));
    const result = await store.removeFailedNodes('pool');
    assert.equal(result.removed, 1);
    assert.equal(store.nodes('pool').length, 1);
    assert.equal(store.nodes('pool')[0].name, 'OK');
  });
});

test('VPN 池为测速节点建立统一索引', async () => {
  await withStore(async store => {
    const link = 'vless://c18b978e@127.0.0.1:443?encryption=none&security=tls&type=ws#PL';
    const { parseSubscription } = require('./subscriptions');
    const definitions = parseSubscription(link, 'VPN 池');
    store.rebuildPool(definitions, false);
    const node = store.nodes('pool')[0];
    assert.ok(store.nodeById.get(node.id), '池节点必须能被 ProbeManager 按 id 找到');
  });
});
