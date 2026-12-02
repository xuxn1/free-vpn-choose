const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const YAML = require('yaml');
const { SourceStore } = require('./sources');
const { ProbeManager } = require('./probe');
const { startServer } = require('./index');

test('custom subscription API scopes nodes, tests all three sites, exports and removes subscriptions', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'custom-api-test-'));
  const initializeSources = SourceStore.prototype.initialize;
  const initializeProbe = ProbeManager.prototype.initialize;
  const runBatch = ProbeManager.prototype.runBatch;
  SourceStore.prototype.initialize = async function () {};
  ProbeManager.prototype.initialize = async function () { this.binary = 'test-stub'; };
  const tested = [];
  ProbeManager.prototype.runBatch = async function (nodes, targets) {
    tested.push({ ids: nodes.map(node => node.id), targets, mode: this.mode });
    for (const node of nodes) for (const target of targets) {
      this.setResult(node.id, target, { status: 'ok', latency: 25, checkedAt: new Date().toISOString() });
      this.progress.done += 1;
    }
  };
  let instance;
  try {
    instance = await startServer({ host: '127.0.0.1', port: 0, customCacheFile: path.join(directory, 'subscriptions.json'), disableVpnPool: true });
    const api = async (endpoint, method = 'GET', body) => {
      const response = await fetch(`${instance.url}${endpoint}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
    assert.equal((await api('/api/subscriptions')).data.subscriptions.length, 0);
    assert.equal((await api('/api/subscriptions', 'POST', { input: 'invalid' })).status, 400);
    const first = await api('/api/subscriptions', 'POST', { name: 'My subscription', input: 'trojan://secret@127.0.0.1:1#One' });
    assert.equal(first.status, 201);
    const native = { name: 'Clash', type: 'trojan', server: '127.0.0.1', port: 2, password: 'secret' };
    const second = await api('/api/subscriptions', 'POST', { input: YAML.stringify({ proxies: [native] }) });
    assert.equal(second.status, 201);
    assert.equal((await api('/api/nodes?scope=active')).data.nodes.length, 0);
    const custom = (await api('/api/nodes?scope=custom')).data;
    assert.equal(custom.nodes.length, 2);
    assert.equal(custom.sourceCount, 2);
    const start = await api('/api/test', 'POST', { scope: 'custom', ids: [custom.nodes[0].id], target: 'all', mode: 'accurate' });
    assert.equal(start.status, 202);
    assert.equal(start.data.total, 3);
    assert.deepEqual(tested, [{ ids: [custom.nodes[0].id], targets: ['google', 'telegram', 'cloudflare'], mode: 'accurate' }]);
    const after = (await api('/api/nodes?scope=custom')).data.nodes;
    assert.ok(Object.values(after[0].tests).every(result => result.latency === 25));
    assert.ok(Object.values(after[1].tests).every(result => result === null));
    const status = (await api('/api/status')).data;
    assert.equal(status.customSourceCount, 2);
    assert.equal(status.customNodeCount, 2);
    assert.equal(status.customRefreshing, false);
    const exported = await fetch(`${instance.url}/api/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'custom', format: 'clash' }) });
    assert.equal(exported.headers.get('X-Export-Included'), '2');
    assert.deepEqual(YAML.parse(await exported.text()).proxies.find(proxy => proxy.name === 'Clash'), native);
    const noLinks = await api('/api/export', 'POST', { scope: 'custom', format: 'links', ids: [custom.nodes[1].id] });
    assert.equal(noLinks.status, 400);
    assert.match(noLinks.data.error, /Clash YAML/);
    assert.equal((await api(`/api/subscriptions/${first.data.subscription.id}`, 'DELETE')).status, 200);
    assert.equal((await api(`/api/subscriptions/${second.data.subscription.id}`, 'DELETE')).status, 200);
    assert.equal((await api('/api/nodes?scope=custom')).data.nodes.length, 0);
  } finally {
    await instance?.close();
    SourceStore.prototype.initialize = initializeSources;
    ProbeManager.prototype.initialize = initializeProbe;
    ProbeManager.prototype.runBatch = runBatch;
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('custom-api-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
