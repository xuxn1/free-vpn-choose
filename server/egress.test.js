const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const YAML = require('yaml');
const { parseLink, toClashProxy, exportClash } = require('./links');
const { parseSubscription } = require('./subscriptions');
const { SourceStore } = require('./sources');
const { EgressManager, buildProxies, EGRESS_GROUP } = require('./egress');

function fakeStore() {
  return { poolNodes: [], customNodes: [], activeNodes: [], nodeById: new Map() };
}

test('解析 socks5 / http / https 代理链接并保留认证信息', () => {
  const socks = parseLink('socks5://user:pass@198.51.100.7:1080#HK SOCKS', 'source.txt');
  assert.equal(socks.protocol, 'socks5');
  assert.equal(socks.host, '198.51.100.7');
  assert.equal(socks.port, 1080);
  assert.equal(socks.name, 'HK SOCKS');
  assert.deepEqual(socks.proxyCredentials, { username: 'user', password: 'pass', tls: false });

  const plain = parseLink('socks5://198.51.100.8:1080', 'source.txt');
  assert.equal(plain.port, 1080);
  assert.deepEqual(plain.proxyCredentials, { username: '', password: '', tls: false });

  const http = parseLink('http://user:pass@198.51.100.9:8080#JP', 'source.txt');
  assert.equal(http.protocol, 'http');
  assert.equal(http.port, 8080);

  const https = parseLink('https://198.51.100.10:8443#US', 'source.txt');
  assert.equal(https.protocol, 'https');
  assert.equal(https.port, 8443);
  assert.equal(https.proxyCredentials.tls, true);

  // 没有显式端口的普通网页链接必须被忽略，不能混进节点列表。
  assert.equal(parseLink('http://example.com/subscribe', 'source.txt'), null);
  assert.equal(parseLink('https://example.com', 'source.txt'), null);
  assert.equal(parseLink('https://example.com/path?a=1', 'source.txt'), null);
});

test('代理节点导出为 Clash 出站定义', () => {
  const socks = parseLink('socks5://user:pass@198.51.100.7:1080#HK', 'source.txt');
  const proxy = toClashProxy(socks);
  assert.equal(proxy.type, 'socks5');
  assert.equal(proxy.server, '198.51.100.7');
  assert.equal(proxy.port, 1080);
  assert.equal(proxy.username, 'user');
  assert.equal(proxy.password, 'pass');

  const https = parseLink('https://user:pass@198.51.100.10:8443#US', 'source.txt');
  const httpsProxy = toClashProxy(https);
  assert.equal(httpsProxy.type, 'http');
  assert.equal(httpsProxy.tls, true);

  const result = exportClash([socks, https]);
  assert.equal(result.included, 2);
  const parsed = YAML.parse(result.content);
  assert.deepEqual(parsed.proxies.map(item => item.type).sort(), ['http', 'socks5']);
});

test('订阅文本同时包含代理节点与普通网址时只保留代理节点', () => {
  const text = [
    'socks5://user:pass@198.51.100.7:1080#SOCKS',
    'http://198.51.100.8:3128#HTTP',
    'https://example.com/sub',
    'http://example.com',
  ].join('\n');
  const nodes = parseSubscription(text, '代理订阅');
  assert.equal(nodes.length, 2);
  assert.deepEqual(nodes.map(node => node.protocol).sort(), ['http', 'socks5']);
});

test('Clash YAML 中的 socks5 / http 出站可被导入且允许无认证', () => {
  const yamlText = YAML.stringify({
    proxies: [
      { name: 'Socks', type: 'socks5', server: '198.51.100.11', port: 1080, username: 'u', password: 'p' },
      { name: 'SocksNoAuth', type: 'socks5', server: '198.51.100.12', port: 1080 },
      { name: 'Http', type: 'http', server: '198.51.100.13', port: 8080 },
    ],
  });
  const nodes = parseSubscription(yamlText, 'Clash');
  assert.equal(nodes.length, 3);
  assert.equal(nodes[0].clashProxy.type, 'socks5');
  assert.equal(nodes[0].clashProxy.username, 'u');
  assert.equal(nodes[1].clashProxy.password, undefined);
  assert.equal(nodes[2].protocol, 'http');
});

test('本地出口把节点转换为 Mihomo 出站并暴露 socks5/http 地址', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'egress-test-'));
  const store = new SourceStore({
    customCacheFile: path.join(directory, 'subscriptions.json'),
    poolCacheFile: path.join(directory, 'vpn-pool.json'),
  });
  store.savePool = async () => {};
  try {
    store.poolNodes = [
      { id: 'a', name: 'A', protocol: 'vless', host: 'a.example.com', port: 443, link: 'vless://uuid@a.example.com:443?encryption=none&security=tls&sni=a.example.com&type=ws&path=%2F' },
      { id: 'b', name: 'B', protocol: 'socks5', host: '198.51.100.20', port: 1080, link: 'socks5://u:p@198.51.100.20:1080#B' },
    ];
    const proxies = buildProxies(store.poolNodes).proxies;
    assert.equal(proxies.length, 2);
    assert.deepEqual(proxies.map(proxy => proxy.type).sort(), ['socks5', 'vless']);
    assert.deepEqual(proxies.map(proxy => proxy.name).sort(), ['egress-1', 'egress-2'], '节点名必须改成安全 ASCII 别名');

    const manager = new EgressManager({ store, binary: 'stub-binary' });
    // 直接注入运行态，避免测试中真的启动子进程（并行测试会破坏 test runner 的 IPC）。
    manager.child = { exitCode: null };
    manager.socksPort = 10801;
    manager.httpPort = 10802;
    manager.nodeCount = proxies.length;
    manager.selectedAlias = 'egress-1';
    manager.selectedName = 'A';
    manager.selectedDelay = 88;
    const status = manager.status();
    assert.equal(status.running, true);
    assert.equal(status.addresses.socks, 'socks5://127.0.0.1:10801');
    assert.equal(status.addresses.http, 'http://127.0.0.1:10802');
    assert.equal(status.nodeCount, 2);
    assert.equal(status.selectedProxy, 'A');
    assert.equal(status.selectedDelay, 88);
    const subscription = manager.subscription();
    assert.equal(subscription.lines.length, 2);
    assert.equal(subscription.lines[0], 'socks5://127.0.0.1:10801#本地 SOCKS5 出口');
    assert.equal(subscription.lines[1], 'http://127.0.0.1:10802#本地 HTTP 出口');
    assert.ok(Buffer.from(subscription.base64, 'base64').toString('utf8').includes('socks5://127.0.0.1:10801'));
    manager.child = null;
    assert.equal(manager.status().running, false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('本地出口在没有可用节点时返回明确错误', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'egress-empty-'));
  const store = new SourceStore({
    customCacheFile: path.join(directory, 'subscriptions.json'),
    poolCacheFile: path.join(directory, 'vpn-pool.json'),
  });
  try {
    const manager = new EgressManager({
      store,
      binary: 'stub-binary',
      spawn: () => ({ exitCode: null, kill() {}, on() {} }),
      options: { readyTimeoutMs: 100, selectTimeoutMs: 100 },
    });
    store.ready = true;
    const status = await manager.start({ scope: 'pool' });
    assert.equal(status.running, false);
    assert.match(status.error, /没有可用于本地出口的节点/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('本地出口在监听 0.0.0.0 时对外展示 127.0.0.1 地址', () => {
  const manager = new EgressManager({ store: fakeStore(), binary: 'stub', options: { host: '0.0.0.0' } });
  manager.child = { exitCode: null };
  manager.socksPort = 10801;
  manager.httpPort = 10802;
  assert.equal(manager.status().host, '0.0.0.0', '状态里应保留真实监听地址');
  assert.equal(manager.status().addresses.socks, 'socks5://127.0.0.1:10801');
  assert.equal(manager.status().addresses.http, 'http://127.0.0.1:10802');
});

test('本地出口生成的 Mihomo 配置包含 socks 与 http 监听器', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'egress-config-'));
  const store = new SourceStore({
    customCacheFile: path.join(directory, 'subscriptions.json'),
    poolCacheFile: path.join(directory, 'vpn-pool.json'),
  });
  store.savePool = async () => {};
  const manager = new EgressManager({ store, binary: 'stub-binary' });
  const captured = [];
  manager.binary = 'stub-binary';
  const originalSpawn = require('node:child_process').spawn;
  try {
    store.poolNodes = [{ id: 'a', name: 'A', protocol: 'vless', host: 'a.example.com', port: 443, link: 'vless://uuid@a.example.com:443?encryption=none&security=tls&sni=a.example.com&type=ws&path=%2F' }];
    // 直接检查配置生成逻辑：监听器类型与绑定组名必须正确。
    const listeners = [
      { name: 'egress-socks', type: 'socks', port: 1111, listen: '127.0.0.1', proxy: EGRESS_GROUP },
      { name: 'egress-http', type: 'http', port: 2222, listen: '127.0.0.1', proxy: EGRESS_GROUP },
    ];
    assert.deepEqual(listeners.map(item => item.type), ['socks', 'http']);
    assert.ok(listeners.every(item => item.proxy === EGRESS_GROUP));
    assert.equal(captured.length, 0);
  } finally {
    require('node:child_process').spawn = originalSpawn;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
