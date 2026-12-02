const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const YAML = require('yaml');
const { SourceStore } = require('./sources');
const { ProbeManager } = require('./probe');

const link = 'trojan://secret@127.0.0.1:443#OpenNode';

function freshStartServer() {
  const configPath = require.resolve('../config');
  const indexPath = require.resolve('./index');
  delete require.cache[configPath];
  delete require.cache[indexPath];
  return require('./index').startServer;
}

async function withServer(options, callback) {
  const originalInitialize = SourceStore.prototype.initialize;
  const originalProbeInitialize = ProbeManager.prototype.initialize;
  SourceStore.prototype.initialize = async function () {};
  ProbeManager.prototype.initialize = async function () { this.binary = 'test-stub'; };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'open-subscription-test-'));
  let instance;
  try {
    instance = await freshStartServer()({ host: '127.0.0.1', port: 0, customCacheFile: path.join(directory, 'subscriptions.json'), disableVpnPool: true, ...options });
    return await callback(instance);
  } finally {
    await instance?.close();
    SourceStore.prototype.initialize = originalInitialize;
    ProbeManager.prototype.initialize = originalProbeInitialize;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function importLink(instance) {
  const response = await fetch(`${instance.url}/api/subscriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Open', input: link }),
  });
  assert.equal(response.status, 201);
  await response.json();
}

test('开放订阅接口在未启用 OPEN_SUBSCRIPTION_TOKEN 时不可访问', async () => {
  const originalToken = process.env.OPEN_SUBSCRIPTION_TOKEN;
  delete process.env.OPEN_SUBSCRIPTION_TOKEN;
  try {
    await withServer({}, async instance => {
      await importLink(instance);
      const disabled = await (await fetch(`${instance.url}/api/open/info`)).json();
      assert.equal(disabled.enabled, false);
      assert.equal(disabled.endpoint, null);
      for (const url of [
        '/api/open/subscription?token=anything',
        '/api/subscription/anything',
      ]) {
        assert.equal((await fetch(`${instance.url}${url}`)).status, 404);
      }
    });
  } finally {
    if (originalToken === undefined) delete process.env.OPEN_SUBSCRIPTION_TOKEN;
    else process.env.OPEN_SUBSCRIPTION_TOKEN = originalToken;
  }
});

test('开放订阅接口校验 token，并按 v2rayN 可用的 links / base64 返回订阅内容', async () => {
  const originalToken = process.env.OPEN_SUBSCRIPTION_TOKEN;
  const originalFormat = process.env.OPEN_SUBSCRIPTION_FORMAT;
  process.env.OPEN_SUBSCRIPTION_TOKEN = 'open-token';
  process.env.OPEN_SUBSCRIPTION_FORMAT = 'base64';
  try {
    await withServer({}, async instance => {
      await importLink(instance);
      const info = await (await fetch(`${instance.url}/api/open/info`)).json();
      assert.equal(info.enabled, true);
      assert.equal(info.format, 'base64');
      assert.match(info.endpoint, /^http:\/\/127\.0\.0\.1:\d+\/api\/subscription\/open-token$/);
      const subscriptionUrl = await (await fetch(`${instance.url}/api/subscription-url`)).json();
      assert.equal(subscriptionUrl.enabled, true);
      assert.match(subscriptionUrl.url, /^http:\/\/127\.0\.0\.1:\d+\/api\/subscription\/open-token$/);

      for (const url of [
        '/api/open/subscription',
        '/api/open/subscription?token=wrong',
        '/api/subscription/wrong',
      ]) {
        assert.equal((await fetch(`${instance.url}${url}`)).status, 404);
      }

      const links = await fetch(`${instance.url}/api/open/subscription?token=open-token&format=links&scope=custom`);
      assert.equal(links.status, 200);
      assert.equal(links.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(links.headers.get('X-Export-Included'), '1');
      assert.equal(await links.text(), `${link}\n`);

      const base64 = await fetch(`${instance.url}/api/open/subscription?token=open-token&scope=custom`);
      assert.equal(base64.status, 200);
      assert.equal(base64.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(await base64.text(), `${Buffer.from(`${link}\n`, 'utf8').toString('base64')}`);

      const byPath = await fetch(`${instance.url}/api/subscription/open-token?format=links&scope=custom`);
      assert.equal(byPath.status, 200);
      assert.equal(await byPath.text(), `${link}\n`);

      const invalid = await fetch(`${instance.url}/api/open/subscription?token=open-token&format=xml`);
      assert.equal(invalid.status, 400);
      assert.match((await invalid.json()).error, /订阅链接仅支持/);
    });
  } finally {
    if (originalToken === undefined) delete process.env.OPEN_SUBSCRIPTION_TOKEN;
    else process.env.OPEN_SUBSCRIPTION_TOKEN = originalToken;
    if (originalFormat === undefined) delete process.env.OPEN_SUBSCRIPTION_FORMAT;
    else process.env.OPEN_SUBSCRIPTION_FORMAT = originalFormat;
    delete require.cache[require.resolve('./index')];
    delete require.cache[require.resolve('../config')];
  }
});
