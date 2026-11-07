const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { _electron: electron } = require('playwright');

async function main() {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'vpn-desktop-smoke-'));
  const fixture = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.end(request.url.endsWith('counts.json')
      ? '{}'
      : 'vless://11111111-1111-4111-8111-111111111111@127.0.0.1:443?security=tls&sni=example.com#Desktop-Smoke\n');
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, SOURCE_BASE_URL: `http://127.0.0.1:${fixture.address().port}/` };
  delete env.ELECTRON_RUN_AS_NODE;
  let application;
  let serviceUrl;
  try {
    const executablePath = process.argv[2] ? path.resolve(process.argv[2]) : require('electron');
    application = await electron.launch({
      executablePath,
      args: [...(process.argv[2] ? [] : [path.resolve(__dirname, '..')]), `--user-data-dir=${userData}`],
      env,
      timeout: 30_000,
    });
    const page = await application.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#metricTotal').getByText('1', { exact: true }).waitFor({ timeout: 30_000 });
    serviceUrl = new URL(page.url()).origin;
    assert.match(serviceUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(await page.title(), '节点调度台');
    const status = await (await fetch(`${serviceUrl}/api/status`)).json();
    assert.equal(status.probeAvailable, true, 'bundled Mihomo must be available');
    const details = await application.evaluate(async ({ app, BrowserWindow }) => {
      const moduleRequire = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/package.json`);
      const { findMihomo } = moduleRequire('./server/probe.js');
      const binary = await findMihomo();
      const version = moduleRequire('node:child_process').execFileSync(binary, ['-v'], { encoding: 'utf8', windowsHide: true });
      const preferences = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
      return { cache: process.env.CACHE_DIR, userData: app.getPath('userData'), binary, version, preferences };
    });
    assert.equal(details.cache, path.join(details.userData, 'cache'));
    assert.equal(details.userData, userData, 'tests must use an isolated user data directory');
    assert.equal(details.preferences.nodeIntegration, false);
    assert.equal(details.preferences.contextIsolation, true);
    assert.equal(details.preferences.sandbox, true);
    assert.match(details.version, /mihomo/i);
    if (process.argv[2]) assert.match(details.binary, /app\.asar\.unpacked/);
    const originalClipboard = await application.evaluate(({ clipboard }) => clipboard.readText());
    try {
      await page.locator('#copyFiltered').click();
      await page.locator('#toast').filter({ hasText: /^已复制/ }).waitFor();
      const copied = await application.evaluate(({ clipboard }) => clipboard.readText());
      assert.match(copied, /^vless:\/\//);
    } finally {
      await application.evaluate(({ clipboard }, value) => clipboard.writeText(value), originalClipboard);
    }
    assert.deepEqual(errors, []);
    await fs.mkdir(path.resolve(__dirname, '..', '.cache'), { recursive: true });
    await page.screenshot({ path: path.resolve(__dirname, '..', '.cache', 'desktop-smoke.png') });
    console.log('Desktop smoke test passed:', JSON.stringify({ executablePath, cache: details.cache, binary: details.binary, mihomo: details.version.trim() }));
  } finally {
    if (application) await application.close();
    await new Promise(resolve => fixture.close(resolve));
    await fs.rm(userData, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  }
  if (serviceUrl) await assert.rejects(fetch(`${serviceUrl}/api/status`), 'closing the app must release the HTTP listener');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
