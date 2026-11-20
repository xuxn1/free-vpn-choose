import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const nodes = [
  { id: 'a', name: '日本 东京 01', protocol: 'vmess', host: 'jp.example.com', port: 443, country: '日本', city: '东京', ip: '198.51.100.1', source: 'vpn.txt', link: 'vmess://alpha', tests: { google: { latency: 120, status: 'ok' }, telegram: { status: 'timeout' }, cloudflare: { latency: 90, status: 'ok' } } },
  { id: 'b', name: '美国 纽约 02', protocol: 'trojan', host: 'us.example.com', port: 443, country: '美国', city: '纽约', ip: '198.51.100.2', source: 'vpn2.txt', link: 'trojan://beta', tests: {} },
  { id: 'c', name: '德国 柏林 03', protocol: 'shadowsocks', host: 'de.example.com', port: 8388, country: '德国', city: '柏林', ip: '198.51.100.3', source: 'vpn3.txt', link: 'ss://gamma', tests: { google: { latency: 300, status: 'ok' }, telegram: { latency: 400, status: 'ok' }, cloudflare: { latency: 250, status: 'ok' } } }
];

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const address = server.httpServer.address();
let browser;
let page;
const apiCalls = [];
const errors = [];
const customNode = { id: 'private-node', name: '我的香港节点', protocol: 'vless', host: '198.51.100.10', port: 443, country: 'HK', source: '私人订阅', link: 'vless://private@198.51.100.10:443#HK', tests: {} };
let subscriptions = [];
let customRefreshPolls = 0;

try {
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    browser = await chromium.launch({ headless: true });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const requestBody = route.request().postDataJSON?.();
    const method = route.request().method();
    apiCalls.push({ path, method, scope: url.searchParams.get('scope'), body: requestBody });
    let body;
    if (path === '/api/subscriptions' && method === 'POST') {
      if (requestBody.input === 'not-a-subscription') {
        await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: '未找到可用的节点，请检查订阅内容' }) });
        return;
      }
      const subscription = { id: 'private-subscription', name: requestBody.name || '私人订阅', url: requestBody.input, nodeCount: 1, lastRefresh: new Date().toISOString(), error: null };
      subscriptions = [subscription];
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ subscription, total: 1 }) });
      return;
    } else if (path === '/api/subscriptions') body = { subscriptions };
    else if (path === '/api/subscriptions/private-subscription' && method === 'DELETE') {
      subscriptions = [];
      body = { message: '已移除订阅' };
    } else if (path === '/api/refresh' && requestBody?.scope === 'custom') {
      customRefreshPolls = 2;
      body = { message: '已开始刷新自定义订阅' };
    } else if (path === '/api/nodes') {
      const custom = url.searchParams.get('scope') === 'custom';
      body = { nodes: custom ? subscriptions.length ? [customNode] : [] : nodes, updatedAt: new Date().toISOString(), sourceCount: custom ? subscriptions.length : 3 };
    } else if (path === '/api/status') body = { probeAvailable: true, testing: false, progress: { done: 0, total: 0 }, sourceError: null, customRefreshing: customRefreshPolls-- > 0, customSourceError: null, customNodeCount: subscriptions.length, customSourceCount: subscriptions.length };
    else if (path === '/api/network') body = { interfaces: [{ name: 'Ethernet', address: '192.0.2.5', internal: false }], selectedInterface: requestBody?.interfaceName || null, directIp: '203.0.113.8' };
    else if (path === '/api/export') {
      await route.fulfill({ status: 200, contentType: 'text/plain', body: 'proxies: []' });
      return;
    } else body = { message: '已开始测速' };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.locator('#metricTotal').getByText('3').waitFor();
  assert.equal(await page.locator('#tableCount').textContent(), '3 条');
  assert.equal(await page.locator('#metricReady').textContent(), '2');

  await page.locator('#searchInput').fill('东京');
  await page.waitForFunction(() => document.querySelector('#tableCount').textContent.startsWith('1 条'));
  await page.locator('#searchInput').fill('');
  await page.waitForFunction(() => document.querySelector('#tableCount').textContent === '3 条');
  await page.locator('#protocolFilter').selectOption('TROJAN');
  assert.match(await page.locator('#tableCount').textContent(), /^1 条/);
  await page.locator('#protocolFilter').selectOption('all');

  const box = await page.locator('#tableHost').boundingBox();
  await page.mouse.click(box.x + 23, box.y + 70);
  await page.waitForFunction(() => document.querySelector('#selectionCount').textContent.includes('已选 1 条'));
  await page.locator('#testSelected').click();
  assert.deepEqual(apiCalls.find(call => call.path === '/api/test')?.body.ids, ['a']);
  assert.equal(apiCalls.find(call => call.path === '/api/test')?.body.mode, 'quick');

  await page.locator('[data-mode="accurate"]').click();
  await page.locator('#testSelected').click();
  assert.equal(apiCalls.filter(call => call.path === '/api/test').at(-1)?.body.mode, 'accurate');

  await page.mouse.click(box.x + 1339, box.y + 70);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'vmess://alpha');

  await page.mouse.click(box.x + 120, box.y + 22);
  await page.waitForFunction(() => document.querySelector('#sortField').value === 'name');
  assert.equal(await page.locator('#sortField').inputValue(), 'name');

  const download = page.waitForEvent('download');
  await page.locator('#exportButton').click();
  await page.locator('#exportRange').selectOption('selected');
  await page.locator('[data-export="clash"]').click();
  assert.match((await download).suggestedFilename(), /vpn-nodes-clash-.*\.yaml/);
  assert.deepEqual(apiCalls.find(call => call.path === '/api/export')?.body.ids, ['a']);

  await page.locator('#exportButton').click();
  await page.locator('[data-copy-export="clash"]').click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) === 'proxies: []');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'proxies: []');

  const networkUpdate = page.waitForRequest(request => request.url().includes('/api/network') && request.method() === 'POST');
  await page.locator('#networkInterface').selectOption('Ethernet');
  assert.equal((await networkUpdate).postDataJSON().interfaceName, 'Ethernet');

  await page.locator('[data-scope="custom"]').click();
  await page.waitForFunction(() => document.querySelector('#metricTotal').textContent === '0');
  assert.equal(await page.locator('#selectionCount').textContent(), '已选 0 条');
  assert.equal(await page.locator('#testFiltered').isDisabled(), true);
  await page.locator('#subscriptionName').fill('私人订阅 <b>名称</b>');
  await page.locator('#subscriptionInput').fill('https://example.com/private?token=example');
  await page.locator('#importSubscription').click();
  await page.waitForFunction(() => document.querySelector('#metricTotal').textContent === '1');
  assert.match(await page.locator('#subscriptionList').textContent(), /私人订阅 <b>名称<\/b>/);
  assert.equal(await page.locator('#subscriptionList b').count(), 0, 'Subscription names must render as text');
  assert.equal(await page.locator('#metricSources').textContent(), '1');
  assert.equal(apiCalls.filter(call => call.path === '/api/subscriptions' && call.method === 'POST').at(-1)?.body.input, 'https://example.com/private?token=example');

  await page.locator('[data-mode="quick"]').click();
  await page.locator('#testFiltered').click();
  assert.deepEqual(apiCalls.filter(call => call.path === '/api/test').at(-1)?.body, { ids: ['private-node'], scope: 'custom', target: 'all', mode: 'quick' });
  await page.locator('#selectAll').check();
  await page.locator('[data-mode="accurate"]').click();
  await page.locator('#testSelected').click();
  assert.deepEqual(apiCalls.filter(call => call.path === '/api/test').at(-1)?.body, { ids: ['private-node'], scope: 'custom', target: 'all', mode: 'accurate' });
  await page.locator('#exportButton').click();
  await page.locator('[data-copy-export="clash"]').click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) === 'proxies: []');
  assert.equal(apiCalls.filter(call => call.path === '/api/export').at(-1)?.body.scope, 'custom');
  assert.deepEqual(apiCalls.filter(call => call.path === '/api/export').at(-1)?.body.ids, ['private-node']);

  await page.locator('#refreshButton').click();
  await page.waitForFunction(() => document.querySelector('#refreshButton').disabled);
  assert.equal(apiCalls.filter(call => call.path === '/api/refresh').at(-1)?.body.scope, 'custom');
  await page.waitForFunction(() => !document.querySelector('#refreshButton').disabled, null, { timeout: 15000 });

  const importCount = apiCalls.filter(call => call.path === '/api/subscriptions' && call.method === 'POST').length;
  await page.reload();
  await page.locator('[data-scope="custom"]').click();
  await page.waitForFunction(() => document.querySelector('#metricTotal').textContent === '1');
  assert.match(await page.locator('#subscriptionList').textContent(), /私人订阅/);
  assert.equal(apiCalls.filter(call => call.path === '/api/subscriptions' && call.method === 'POST').length, importCount, 'Reload must fetch saved subscriptions without reimporting');

  await page.locator('#subscriptionInput').fill('not-a-subscription');
  await page.locator('#importSubscription').click();
  await page.locator('#subscriptionError').getByText('未找到可用的节点，请检查订阅内容').waitFor();
  assert.equal(await page.locator('#subscriptionInput').inputValue(), 'not-a-subscription', 'Failed import must retain the input');
  assert.equal(await page.locator('#metricTotal').textContent(), '1', 'Failed import must preserve existing nodes');

  await page.locator('#subscriptionInput').fill('');
  await page.locator('#searchInput').fill('不存在的节点');
  await page.waitForFunction(() => document.querySelector('#tableCount').textContent.startsWith('0 条'));
  await page.locator('[data-scope="active"]').click();
  await page.waitForFunction(() => document.querySelector('#tableCount').textContent === '3 条');
  assert.equal(await page.locator('#searchInput').inputValue(), '', 'Scope changes must reset stale filters');
  await page.locator('[data-scope="custom"]').click();
  await page.waitForFunction(() => document.querySelector('#tableCount').textContent === '1 条');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Custom subscriptions must fit mobile width');
  const inputBox = await page.locator('#subscriptionInput').boundingBox();
  assert.ok(inputBox.width > 200 && inputBox.x + inputBox.width <= 390);
  await page.locator('[data-remove-subscription="private-subscription"]').click();
  await page.waitForFunction(() => document.querySelector('#metricTotal').textContent === '0');
  assert.ok(apiCalls.some(call => call.path === '/api/subscriptions/private-subscription' && call.method === 'DELETE'));
  assert.equal(await page.locator('#testFiltered').isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log('Frontend smoke test passed');
} finally {
  await browser?.close();
  await server.close();
}
