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
const poolNode = { id: 'pool-node', name: 'VPN 池节点', protocol: 'vless', host: 'pool.example.com', port: 443, country: 'US', source: 'VPN 池', link: 'vless://pool@pool.example.com:443#Pool', tests: { google: { latency: 50, status: 'ok' } } };
let subscriptions = [];
let customRefreshPolls = 0;

async function testKeepAvailable(browser) {
  const cleanupNodes = [
    ...nodes,
    { ...nodes[0], id: 'failed-jp', link: 'trojan://failed-jp', tests: { google: { status: 'timeout' }, telegram: { status: 'error' }, cloudflare: { status: 'failed' } } },
    { ...nodes[1], id: 'failed-us', link: 'trojan://failed-us', tests: { google: { status: 'unstable' }, telegram: { status: 'unsupported' }, cloudflare: { status: 'unavailable' } } },
    { ...nodes[0], id: 'partial', link: 'trojan://partial', tests: { google: { status: 'failed' }, telegram: { status: 'pending' }, cloudflare: null } },
    { ...nodes[0], id: 'in-progress', link: 'trojan://in-progress', tests: { google: { status: 'failed' }, telegram: { status: 'testing' }, cloudflare: { status: 'failed' } } },
    { ...nodes[0], id: 'zero-delay', link: 'trojan://zero-delay', tests: { google: { status: 'failed', latency: 0 }, telegram: { status: 'failed' }, cloudflare: { status: 'failed' } } }
  ];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const cleanup = await context.newPage();
  cleanup.on('pageerror', error => errors.push(error.message));
  const calls = [];
  let version = 1;
  let testing = false;
  await cleanup.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    calls.push({ path, body });
    let data;
    if (path === '/api/nodes') data = { nodes: cleanupNodes, sourceCount: 3, version };
    else if (path === '/api/status') data = { probeAvailable: true, testing, refreshing: false, customRefreshing: false, version };
    else if (path === '/api/network') data = { interfaces: [], selectedInterface: null };
    else if (path === '/api/subscriptions') data = { subscriptions: [] };
    else if (path === '/api/export') {
      await route.fulfill({ contentType: 'text/plain', body: 'proxies: []' });
      return;
    } else data = { message: '已开始刷新订阅' };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
  });

  try {
    await cleanup.goto(`http://127.0.0.1:${address.port}`);
    await cleanup.waitForFunction(() => document.querySelector('#metricTotal').textContent === '8');
    assert.equal(await cleanup.locator('#keepAvailable').isEnabled(), true);

    testing = true;
    version += 1;
    await cleanup.waitForFunction(() => document.querySelector('#keepAvailable').disabled);
    testing = false;
    version += 1;
    await cleanup.waitForFunction(() => !document.querySelector('#keepAvailable').disabled);

    await cleanup.locator('#countryFilter').selectOption('日本');
    await cleanup.locator('#selectAll').check();
    assert.equal(await cleanup.locator('#selectionCount').textContent(), '已选 5 条');
    await cleanup.locator('#keepAvailable').click();
    assert.equal(await cleanup.locator('#metricTotal').textContent(), '7', 'Cleanup must only remove fully failed nodes in the current filtered list');
    assert.equal(await cleanup.locator('#tableCount').textContent(), '4 条 / 共 7 条');
    assert.equal(await cleanup.locator('#selectionCount').textContent(), '已选 4 条', 'Removed nodes must also leave the selection');
    assert.equal(await cleanup.locator('#keepAvailable').isDisabled(), true, 'Partially available, pending and in-progress nodes must be kept');

    await cleanup.locator('#exportButton').click();
    await cleanup.locator('#exportRange').selectOption('selected');
    const exported = cleanup.waitForRequest(request => new URL(request.url()).pathname === '/api/export');
    await cleanup.locator('[data-copy-export="clash"]').click();
    assert.deepEqual((await exported).postDataJSON().ids.sort(), ['a', 'in-progress', 'partial', 'zero-delay']);

    await cleanup.locator('#countryFilter').selectOption('all');
    await cleanup.locator('#keepAvailable').click();
    assert.equal(await cleanup.locator('#metricTotal').textContent(), '6');
    assert.equal(await cleanup.locator('#metricReady').textContent(), '3', 'Successful zero-millisecond results must be retained');
    assert.equal(await cleanup.locator('#keepAvailable').isDisabled(), true);
    await cleanup.locator('#copyFiltered').click();
    const copied = await cleanup.evaluate(() => navigator.clipboard.readText());
    assert.deepEqual(copied.split(/\r?\n/).sort(), cleanupNodes.filter(node => !node.id.startsWith('failed-')).map(node => node.link).sort(), 'Copy must exclude cleaned rows and retain untested nodes');

    const poll = cleanup.waitForResponse(response => new URL(response.url()).pathname === '/api/nodes');
    version += 1;
    await poll;
    await cleanup.waitForFunction(() => document.querySelector('#metricTotal').textContent === '6');
    assert.equal(await cleanup.locator('#tableCount').textContent(), '6 条', 'Background polling must not restore cleaned rows');
    await cleanup.locator('[data-scope="all"]').click();
    await cleanup.waitForFunction(() => document.querySelector('#metricTotal').textContent === '8');
    await cleanup.locator('[data-scope="active"]').click();
    await cleanup.waitForFunction(() => document.querySelector('#metricTotal').textContent === '6');

    await cleanup.locator('#refreshButton').click();
    await cleanup.waitForFunction(() => document.querySelector('#metricTotal').textContent === '8');
    assert.equal(await cleanup.locator('#keepAvailable').isEnabled(), true, 'Explicit subscription refresh must restore cleaned nodes');
    await cleanup.locator('#keepAvailable').click();
    assert.equal(await cleanup.locator('#metricTotal').textContent(), '6');
    await cleanup.reload();
    await cleanup.waitForFunction(() => document.querySelector('#metricTotal').textContent === '8');

    await cleanup.setViewportSize({ width: 390, height: 844 });
    assert.equal(await cleanup.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Cleanup controls must fit mobile width');
    const buttonBox = await cleanup.locator('#keepAvailable').boundingBox();
    assert.ok(buttonBox.x >= 0 && buttonBox.x + buttonBox.width <= 390, 'Cleanup button must remain accessible on mobile');
  } finally {
    await context.close();
  }
}

try {
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch {
    browser = await chromium.launch({ headless: true });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const factoryStatus = (enabled = true) => ({
    enabled, running: false, sourceName: '优选IP工厂', targetSize: 200, poolCount: 2, derivedCount: 1,
    intervalMs: 600000, lastRun: new Date().toISOString(), last: { promoted: 1 },
    totals: { minted: 1, promoted: 1 }, error: null, reason: 'ready',
    library: {
      enabled: true,
      entry: { ranges: 68, source: 'stub', error: null },
      proxy: { domains: 1, total: 2, regions: [{ domain: 'proxyip.hk.test', region: 'hk', count: 2, error: null }], error: null },
      preferred: { sources: 0, count: 0, error: null },
    },
  });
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
      const scope = url.searchParams.get('scope');
      const custom = scope === 'custom';
      const pool = scope === 'pool';
      body = { nodes: pool ? [poolNode] : custom ? subscriptions.length ? [customNode] : [] : nodes, updatedAt: new Date().toISOString(), sourceCount: pool ? 1 : custom ? subscriptions.length : 3 };
    } else if (path === '/api/status') body = { probeAvailable: true, testing: false, progress: { done: 0, total: 0 }, sourceError: null, customRefreshing: customRefreshPolls-- > 0, customSourceError: null, customNodeCount: subscriptions.length, customSourceCount: subscriptions.length };
    else if (path === '/api/network') body = { interfaces: [{ name: 'Ethernet', address: '192.0.2.5', internal: false }], selectedInterface: requestBody?.interfaceName || null, directIp: '203.0.113.8' };
    else if (path === '/api/export') {
      await route.fulfill({ status: 200, contentType: 'text/plain', body: 'proxies: []' });
      return;
    } else if (path === '/api/subscription-url') {
      body = { enabled: true, url: 'http://127.0.0.1:3100/api/subscription/test-token', message: '可直接添加到 v2rayN 的订阅地址' };
    } else if (path === '/api/pool/status') {
      body = { enabled: true, url: 'https://static.v2rayshare.net/2026/09/20260926.txt', name: 'VPN 池', nodeCount: 1, lastRefresh: new Date().toISOString(), error: null, refreshing: false, autoClean: true, checkIntervalMs: 600000 };
    } else if (path === '/api/pool/refresh') {
      body = { message: 'VPN 池已更新', count: 1, lastRefresh: new Date().toISOString() };
    } else if (path === '/api/factory/status') {
      body = factoryStatus();
    } else if (path === '/api/ip-library') {
      body = factoryStatus().library;
    } else if (path === '/api/ip-library/proxyips') {
      body = { region: 'all', total: 1, items: [{ ip: '104.16.1.1', port: 443, region: 'global' }] };
    } else if (path === '/api/ip-library/refresh') {
      body = factoryStatus().library;
    } else if (path === '/api/factory/enabled') {
      body = factoryStatus(Boolean(requestBody?.enabled));
    } else if (path === '/api/factory/run') {
      body = { message: '已开始生成并测速' };
    } else if (path === '/api/factory/purge') {
      body = { message: '已移除 1 个工厂节点', removed: 1 };
    } else if (path === '/api/egress/status') {
      body = { available: true, running: false, nodeCount: 0, addresses: null, error: null };
    } else if (path === '/api/egress/start') {
      body = { available: true, running: true, nodeCount: 1, addresses: { socks: 'socks5://127.0.0.1:10801', http: 'http://127.0.0.1:10802' }, error: null };
    } else if (path === '/api/egress/stop') {
      body = { available: true, running: false, nodeCount: 0, addresses: null, error: null };
    } else if (path === '/api/export' && requestBody?.format === 'proxy') {
      await route.fulfill({ status: 200, contentType: 'text/plain', body: 'socks5://u:p@1.2.3.4:1080#HK\n' });
      return;
    } else if (path === '/api/cleanup-failed') {
      body = { message: '已删除 2 条失败节点', removed: 2 };
    } else body = { message: '已开始测速' };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.locator('#metricTotal').getByText('3').waitFor();
  assert.equal(await page.locator('#tableCount').textContent(), '3 条');
  assert.equal(await page.locator('#metricReady').textContent(), '2');

  await page.locator('#subscriptionUrlValue').getByText('http://127.0.0.1:3100/api/subscription/test-token').waitFor();
  assert.equal(await page.locator('#copySubscriptionUrl').isEnabled(), true);
  await page.locator('#copySubscriptionUrl').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'http://127.0.0.1:3100/api/subscription/test-token');
  assert.equal(await page.locator('#autoCleanup').isChecked(), false);
  await page.locator('#autoCleanup').check();
  assert.equal(await page.evaluate(() => localStorage.getItem('autoCleanup')), '1');
  await page.locator('#autoCleanup').uncheck();
  assert.equal(await page.evaluate(() => localStorage.getItem('autoCleanup')), '0');

  await page.locator('#poolCard:not([hidden])').waitFor();
  assert.match(await page.locator('#poolBadge').textContent(), /自动维护/);
  await page.locator('[data-scope="pool"]').click();
  await page.waitForFunction(() => document.querySelector('#metricTotal').textContent === '1');
  assert.equal(await page.locator('#tableCount').textContent(), '1 条');
  assert.equal(await page.locator('#metricSources').textContent(), '1');
  await page.locator('#poolRefresh').click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('VPN 池已更新'));
  await page.locator('[data-scope="active"]').click();
  await page.waitForFunction(() => document.querySelector('#metricTotal').textContent === '3');

  await page.locator('#factoryCard:not([hidden])').waitFor();
  assert.match(await page.locator('#factoryBadge').textContent(), /自动填充/);
  assert.match(await page.locator('#factoryMeta').textContent(), /池 2\/200 · 工厂 1/);
  await page.locator('#copyProxyIps').click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('反代 IP'));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '104.16.1.1:443');
  await page.locator('#factoryRun').click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('已开始生成'));
  await page.locator('#factoryToggle').uncheck();
  assert.equal(apiCalls.find(call => call.path === '/api/factory/enabled')?.body.enabled, false);

  await page.locator('#egressCard:not([hidden])').waitFor();
  assert.match(await page.locator('#egressBadge').textContent(), /未启动/);
  await page.locator('#egressStart').click();
  await page.waitForFunction(() => document.querySelector('#egressBadge').textContent.includes('运行中'));
  assert.match(await page.locator('#egressMeta').textContent(), /socks5:\/\/127\.0\.0\.1:10801/);
  await page.locator('#copyEgressSocks').click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('socks5://'));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'socks5://127.0.0.1:10801');
  await page.locator('#egressStop').click();
  await page.waitForFunction(() => document.querySelector('#egressBadge').textContent.includes('未启动'));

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

  // The copy-action cell is the last column. With the new sidebar the table is
  // horizontally scrollable, so scroll it fully right before clicking by visible
  // coordinates instead of assuming a fixed absolute offset.
  await page.locator('#tableViewport').evaluate(el => { el.scrollLeft = el.scrollWidth; });
  const scrolledBox = await page.locator('#tableHost').boundingBox();
  await page.mouse.click(scrolledBox.x + 1339, scrolledBox.y + 70);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'vmess://alpha');
  await page.locator('#tableViewport').evaluate(el => { el.scrollLeft = 0; });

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

  // Batch export: selecting rows exposes a dedicated "导出选中" button that opens
  // a format dialog and posts exactly the selected ids to /api/export.
  assert.equal(await page.locator('#exportSelected').isEnabled(), true);
  await page.locator('#exportSelected').click();
  assert.equal(await page.locator('#exportDialog').isVisible(), true);
  assert.match(await page.locator('#exportDialogSummary').textContent(), /已选 1 条/);
  await page.locator('input[name="exportFormat"][value="base64"]').check();
  const bulkExport = page.waitForRequest(request => new URL(request.url()).pathname === '/api/export');
  await page.locator('#exportDialogConfirm').click();
  const bulkBody = (await bulkExport).postDataJSON();
  assert.equal(bulkBody.format, 'base64');
  assert.deepEqual(bulkBody.ids, ['a']);
  assert.equal(bulkBody.scope, 'active');
  assert.equal(await page.locator('#exportDialog').isVisible(), false, 'Dialog must close after starting the export');
  await page.locator('#clearSelection').click();
  assert.equal(await page.locator('#exportSelected').isDisabled(), true);

  // Theme switch changes the document theme without touching the API.
  await page.locator('#themeToggle').click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.locator('#themeToggle').click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');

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
  await testKeepAvailable(browser);
  assert.deepEqual(errors, []);
  console.log('Frontend smoke test passed');
} finally {
  await browser?.close();
  await server.close();
}
