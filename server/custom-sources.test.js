const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { SourceStore } = require('./sources');
const { parseLink } = require('./links');

const first = 'trojan://secret@127.0.0.1:1#First';
const second = 'trojan://secret@127.0.0.1:2#Second';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'custom-subscription-test-'));
  const store = new SourceStore({ customCacheFile: path.join(directory, 'subscriptions.json') });
  t.after(async () => {
    store.close();
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('custom-subscription-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  return store;
}

test('custom subscription imports persist, deduplicate and stay separate from public scopes', async t => {
  const store = await fixture(t);
  store.activeSources.set('public.txt', [first]);
  store.rebuild();
  const result = await store.addSubscription(Buffer.from(`${first}\n${second}\n${first}`).toString('base64'), 'Private');
  assert.equal(result.total, 2);
  assert.equal(result.subscription.name, 'Private');
  assert.equal(store.nodes('active').length, 1);
  assert.equal(store.allNodes.length, 1);
  assert.equal(store.nodes('custom').length, 2);
  const id = parseLink(first).id;
  store.nodeById.get(id).tests.google = { status: 'ok', latency: 12 };
  assert.equal(store.nodes('custom')[0].tests.google.latency, 12);
  store.rebuild();
  assert.equal(store.nodes('custom')[0].tests.google.latency, 12);

  const reloaded = new SourceStore({ customCacheFile: store.customCacheFile });
  t.after(() => reloaded.close());
  await reloaded.initializeCustom();
  assert.equal(reloaded.subscriptions()[0].name, 'Private');
  assert.deepEqual(reloaded.nodes('custom').map(node => node.link), [first, second]);
  await reloaded.removeSubscription(result.subscription.id);
  assert.equal(reloaded.nodes('custom').length, 0);
  assert.deepEqual(JSON.parse(await fs.readFile(store.customCacheFile, 'utf8')).subscriptions, []);
  await store.removeSubscription(result.subscription.id);
  assert.equal(store.nodeById.has(id), true, 'Removing a custom duplicate preserves the public node');
  await assert.rejects(store.removeSubscription('missing'), /不存在/);
});

test('URL subscriptions refresh, preserve their last nodes on errors, and recover without duplicates', async t => {
  const store = await fixture(t);
  let body = first;
  let status = 200;
  const server = http.createServer((req, res) => {
    res.writeHead(status);
    res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/sub?token=private`;
  const imported = await store.addSubscription(url, 'URL feed');
  assert.equal(imported.subscription.url, url);
  body = Buffer.from(second).toString('base64');
  await store.refreshCustom();
  assert.equal(store.nodes('custom')[0].link, second);
  assert.equal(store.subscriptions()[0].error, null);
  status = 503;
  await store.refreshCustom();
  assert.equal(store.nodes('custom')[0].link, second);
  assert.match(store.customSourceError, /保留上次/);
  assert.match(store.subscriptions()[0].error, /503/);
  status = 200;
  body = '<html>Login required</html>';
  await store.refreshCustom();
  assert.equal(store.nodes('custom')[0].link, second);
  status = 200;
  body = first;
  const again = await store.addSubscription(url, 'Renamed');
  assert.equal(again.subscription.id, imported.subscription.id);
  assert.equal(store.subscriptions().length, 1);
  assert.equal(store.customSourceError, null);
  assert.equal(store.nodes('custom')[0].link, first);
});

test('invalid subscription input and failed saves leave existing subscriptions intact', async t => {
  const store = await fixture(t);
  await assert.rejects(store.addSubscription('https://[invalid'), /有效/);
  await assert.rejects(store.addSubscription('not a subscription'), /没有可用节点/);
  assert.equal(store.customRefreshing, false);
  const saved = await store.addSubscription(first, 'Saved');
  store.customRefreshing = true;
  await assert.rejects(store.addSubscription(second), { status: 409 });
  await assert.rejects(store.removeSubscription(saved.subscription.id), { status: 409 });
  store.customRefreshing = false;
  const originalTest = { status: 'ok', latency: 15 };
  store.nodes('custom')[0].tests.google = originalTest;
  store.saveCustom = async () => {
    // Public refresh can finish and rebuild while a custom save is pending.
    await new Promise(resolve => setImmediate(resolve));
    store.rebuild();
    throw new Error('disk failure');
  };
  await assert.rejects(store.addSubscription(second), /保存失败/);
  await assert.rejects(store.removeSubscription(saved.subscription.id), /保存失败/);
  assert.equal(store.subscriptions().length, 1);
  assert.equal(store.nodes('custom').length, 1);
  assert.equal(store.nodes('custom')[0].link, first);
  assert.deepEqual(store.nodes('custom')[0].tests.google, originalTest);
});
