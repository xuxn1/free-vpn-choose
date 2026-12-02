const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { SourceStore } = require('./sources');
const { ProbeManager, findMihomo } = require('./probe');

test('desktop server binds a free port and closes idempotently', async () => {
  const initialize = SourceStore.prototype.initialize;
  SourceStore.prototype.initialize = async function () {};
  const { startServer } = require('./index');
  let desktop;
  try {
    desktop = await startServer({ host: '127.0.0.1', port: 0, disableVpnPool: true });
    assert.notEqual(desktop.server.address().port, 0);
    assert.equal(new URL(desktop.url).port, String(desktop.server.address().port));
    const response = await fetch(`${desktop.url}/api/status`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).testing, false);
    await Promise.all([desktop.close(), desktop.close()]);
    assert.equal(desktop.server.listening, false);
    await assert.rejects(fetch(`${desktop.url}/api/status`));
  } finally {
    if (desktop) await desktop.close();
    SourceStore.prototype.initialize = initialize;
  }
});

test('CACHE_DIR overrides the read-only application directory', () => {
  const directory = path.join(os.tmpdir(), 'node-directory-desktop-cache');
  const output = execFileSync(process.execPath, ['-e', "process.stdout.write(require('./config').cacheDir)"], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, CACHE_DIR: directory },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(output, directory);
});

test('Mihomo paths inside asar resolve to the unpacked executable', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mihomo-asar-test-'));
  const original = process.env.MIHOMO_PATH;
  try {
    const unpacked = path.join(directory, 'app.asar.unpacked', 'mihomo.exe');
    await fs.mkdir(path.dirname(unpacked));
    await fs.writeFile(unpacked, 'fixture');
    process.env.MIHOMO_PATH = path.join(directory, 'app.asar', 'mihomo.exe');
    assert.equal(await findMihomo(), unpacked);
  } finally {
    if (original === undefined) delete process.env.MIHOMO_PATH;
    else process.env.MIHOMO_PATH = original;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('closing the desktop immediately terminates an active Mihomo process', async t => {
  const binary = await findMihomo();
  if (!binary) return t.skip('Mihomo is not installed on this platform');
  const node = { id: 'desktop-test-node', link: 'vless://00000000-0000-0000-0000-000000000000@127.0.0.1:1#Test', tests: {} };
  const store = { nodeById: new Map([[node.id, node]]), version: 0 };
  const manager = new ProbeManager(store, 1);
  manager.binary = binary;
  manager.start([node]);
  try {
    const deadline = Date.now() + 3000;
    while (!manager.child && manager.testing && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const child = manager.child;
    assert.ok(child, 'Mihomo process was launched');
    const exited = new Promise(resolve => child.once('exit', resolve));
    await manager.close();
    await exited;
    assert.equal(child.killed, true);
    assert.equal(manager.child, null);
    assert.equal(manager.testing, false);
    assert.equal(manager.feed, null);
    assert.throws(() => manager.start([node]), /已关闭/);
  } finally {
    await manager.close();
  }
});
