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
    apiCalls.push({ path, method: route.request().method(), body: requestBody });
    let body;
    if (path === '/api/nodes') body = { nodes, updatedAt: new Date().toISOString(), sourceCount: 3 };
    else if (path === '/api/status') body = { probeAvailable: true, testing: false, progress: { done: 0, total: 0 }, sourceError: null };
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
  assert.deepEqual(errors, []);
  console.log('Frontend smoke test passed');
} finally {
  await browser?.close();
  await server.close();
}
