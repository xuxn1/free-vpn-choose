const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SourceStore } = require('./sources');

async function withStore(callback) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cleanup-test-'));
  try {
    const store = new SourceStore({ customCacheFile: path.join(directory, 'subscriptions.json') });
    store.saveCache = async function () {};
    return await callback(store);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('removeFailedNodes removes fully failed nodes from custom subscriptions', async () => {
  await withStore(async store => {
    const okLink = 'trojan://ok@127.0.0.1:443#OK';
    const failedLink = 'trojan://failed@127.0.0.1:443#Failed';
    const { parseSubscription } = require('./subscriptions');
    const definitions = parseSubscription(`${okLink}\n${failedLink}\n`, 'test');
    store.customSources.set('sub', { id: 'sub', name: 'test', url: null, nodes: definitions, lastRefresh: null, error: null });
    store.rebuild();
    const failed = store.customNodes.find(node => node.name === 'Failed');
    failed.tests = Object.fromEntries(['google', 'telegram', 'cloudflare'].map(target => [target, { status: 'timeout', latency: null }]));
    const result = await store.removeFailedNodes('custom');
    assert.equal(result.removed, 1);
    assert.equal(store.customSources.get('sub').nodes.length, 1);
    assert.equal(store.customNodes.length, 1);
    assert.equal(store.customNodes[0].name, 'OK');
  });
});
