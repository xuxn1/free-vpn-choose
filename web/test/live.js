import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import config from '../../config.js';

const api = config.apiUrl;
const response = await fetch(`${api}/api/nodes`);
assert.equal(response.ok, true, 'Start the backend before running the live test');
const { nodes } = await response.json();
assert.ok(nodes.length > 0, 'The backend has not loaded any nodes yet');
const status = await (await fetch(`${api}/api/status`)).json();

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const address = server.httpServer.address();
let browser;
const errors = [];
const testBodies = [];

try {
  try { browser = await chromium.launch({ channel: 'chrome', headless: true }); }
  catch { browser = await chromium.launch({ headless: true }); }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/test', async route => {
    testBodies.push(route.request().postDataJSON());
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ message: '测试请求已验证' }) });
  });
  await page.route('**/api/status', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...status, testing: false, refreshing: false }) });
  });

  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.waitForFunction(() => Number(document.querySelector('#metricTotal').textContent.replaceAll(',', '')) > 0);
  const first = nodes[0];
  await page.locator('#searchInput').fill(first.host);
  await page.waitForFunction(() => document.querySelector('#tableCount').textContent !== `${document.querySelector('#metricTotal').textContent} 条`);
  assert.match(await page.locator('#tableCount').textContent(), /条/);
  await page.locator('#searchInput').fill('');
  await page.waitForFunction(total => document.querySelector('#tableCount').textContent === `${total.toLocaleString('zh-CN')} 条`, nodes.length);
  await page.locator('#protocolFilter').selectOption(first.protocol.toUpperCase());
  assert.ok((await page.locator('#tableCount').textContent()).includes('条'));
  await page.locator('#protocolFilter').selectOption('all');

  const box = await page.locator('#tableHost').boundingBox();
  await page.mouse.click(box.x + 1339, box.y + 70);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(nodes.some(node => node.link === copied), 'Row copy must contain a node URI');

  await page.mouse.click(box.x + 23, box.y + 70);
  await page.waitForFunction(() => document.querySelector('#selectionCount').textContent.includes('已选 1 条'));
  await page.locator('#testSelected').click();
  await page.locator('[data-mode="accurate"]').click();
  await page.locator('#testSelected').click();
  assert.deepEqual(testBodies.map(body => body.mode), ['quick', 'accurate']);
  assert.ok(testBodies.every(body => body.ids.length === 1 && body.scope === 'active'));

  const downloadEvent = page.waitForEvent('download');
  await page.locator('#exportButton').click();
  await page.locator('#exportRange').selectOption('selected');
  await page.locator('[data-export="links"]').click();
  const download = await downloadEvent;
  let content = '';
  for await (const chunk of await download.createReadStream()) content += chunk.toString();
  assert.ok(content.includes(copied), 'Export must contain the selected node URI');

  await page.locator('[data-scope="all"]').click();
  assert.ok(status.allNodeCount > nodes.length, 'Historical data has not loaded yet');
  await page.waitForFunction(expected => Number(document.querySelector('#metricTotal').textContent.replaceAll(',', '')) === expected, status.allNodeCount, { timeout: 30000 });
  assert.ok((await page.locator('#tableCount').textContent()).includes('条'));

  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await mobileContext.newPage();
  mobile.on('pageerror', error => errors.push(error.message));
  await mobile.goto(`http://127.0.0.1:${address.port}`);
  const networkWrap = await mobile.locator('.network-select').boundingBox();
  const networkSelect = await mobile.locator('#networkInterface').boundingBox();
  assert.ok(networkSelect.width >= networkWrap.width - 2, `Mobile network select width ${networkSelect.width} < ${networkWrap.width}`);
  assert.deepEqual(errors, []);
  console.log(`Live frontend test passed with ${nodes.length} active nodes and ${status.allNodeCount} historical-scope nodes`);
} finally {
  await browser?.close();
  await server.close();
}
