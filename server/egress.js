const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const YAML = require('yaml');
const { toClashProxy } = require('./links');
const { findMihomo } = require('./probe');

const EGRESS_GROUP = 'EGRESS';
// 探测目标按顺序尝试：Cloudflare 普遍可达，其次 Google / Telegram。
const EGRESS_CHECK_TARGETS = [
  'https://www.cloudflare.com/cdn-cgi/trace',
  'https://www.google.com/generate_204',
  'https://web.telegram.org/',
];
const MAX_EGRESS_NODES = 200;
const SELECT_TIMEOUT_MS = 15000;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

// Mihomo 的 /proxies/<name>/delay 对含 emoji / 点号 / 引号的名字会 404，
// 因此统一改写成安全的 ASCII 别名，只在展示层保留可读名称。
function safeAlias(index) {
  return `egress-${index + 1}`;
}

function buildProxies(nodes) {
  const proxies = [];
  const labels = new Map();
  let index = 0;
  for (const node of nodes) {
    if (proxies.length >= MAX_EGRESS_NODES) break;
    let proxy;
    try {
      proxy = node.clashProxy ? structuredClone(node.clashProxy) : toClashProxy(node);
    } catch {
      proxy = null;
    }
    if (!proxy || !proxy.server || !proxy.port || !proxy.type) continue;
    if (proxy['dialer-proxy']) continue;
    const alias = safeAlias(index);
    index += 1;
    proxy.name = alias;
    proxies.push(proxy);
    labels.set(alias, {
      name: node.name || `${node.protocol} ${node.host}:${node.port}`,
      protocol: node.protocol,
      host: node.host,
      port: node.port,
      id: node.id,
    });
  }
  return { proxies, labels };
}

class EgressManager {
  constructor({ store, binary = null, spawn: spawnImpl = null, options = {}, logger = console } = {}) {
    this.store = store;
    this.logger = logger;
    this.binary = binary || options.binary || null;
    this.maxNodes = options.maxNodes || MAX_EGRESS_NODES;
    this.spawn = spawnImpl || options.spawn || spawn;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 6000;
    this.selectTimeoutMs = options.selectTimeoutMs ?? SELECT_TIMEOUT_MS;
    this.checkTimeoutMs = options.checkTimeoutMs ?? 5000;
    // listenHost 是实际监听地址，advertiseHost 是展示给用户、可以直接粘贴使用的地址。
    this.listenHost = options.host || '127.0.0.1';
    this.advertiseHost = options.advertiseHost
      || (this.listenHost === '0.0.0.0' || this.listenHost === '::' ? '127.0.0.1' : this.listenHost);
    this.child = null;
    this.dir = null;
    this.socksPort = null;
    this.httpPort = null;
    this.controllerPort = null;
    this.nodeCount = 0;
    this.selectedAlias = null;
    this.selectedName = null;
    this.selectedDelay = null;
    this.error = null;
    this.startedAt = null;
    this.stopping = false;
    this.labels = new Map();
  }

  async initialize() {
    if (!this.binary) this.binary = await findMihomo();
  }

  get available() { return Boolean(this.binary); }
  get running() { return Boolean(this.child) && this.child.exitCode === null; }

  addresses() {
    if (!this.running) return null;
    return {
      socks: `socks5://${this.advertiseHost}:${this.socksPort}`,
      http: `http://${this.advertiseHost}:${this.httpPort}`,
    };
  }

  subscription() {
    const addresses = this.addresses();
    if (!addresses) return null;
    const lines = [
      `${addresses.socks}#本地 SOCKS5 出口`,
      `${addresses.http}#本地 HTTP 出口`,
    ];
    return {
      lines,
      base64: Buffer.from(`${lines.join('\n')}\n`, 'utf8').toString('base64'),
    };
  }

  status() {
    return {
      available: this.available,
      running: this.running,
      host: this.listenHost,
      advertiseHost: this.advertiseHost,
      socksPort: this.socksPort,
      httpPort: this.httpPort,
      nodeCount: this.nodeCount,
      selectedProxy: this.selectedName,
      selectedDelay: this.selectedDelay,
      startedAt: this.startedAt,
      error: this.error,
      addresses: this.addresses(),
      subscription: this.subscription(),
    };
  }

  async stop() {
    if (!this.child) {
      this.socksPort = null;
      this.httpPort = null;
      this.controllerPort = null;
      this.nodeCount = 0;
      this.selectedAlias = null;
      this.selectedName = null;
      this.selectedDelay = null;
      this.startedAt = null;
      return { stopped: false };
    }
    this.stopping = true;
    const child = this.child;
    this.child = null;
    try { child.kill(); } catch {}
    await new Promise(resolve => setTimeout(resolve, 400));
    this.socksPort = null;
    this.httpPort = null;
    this.controllerPort = null;
    this.nodeCount = 0;
    this.selectedAlias = null;
    this.selectedName = null;
    this.selectedDelay = null;
    this.startedAt = null;
    this.labels = new Map();
    this.stopping = false;
    if (this.dir) {
      await fs.rm(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
      this.dir = null;
    }
    return { stopped: true };
  }

  async close() {
    await this.stop();
  }

  async controller(pathname, init) {
    const response = await fetch(`http://127.0.0.1:${this.controllerPort}${pathname}`, init);
    return response;
  }

  async proxyDelay(alias, timeout = this.checkTimeoutMs) {
    for (const target of EGRESS_CHECK_TARGETS) {
      try {
        const response = await this.controller(
          `/proxies/${encodeURIComponent(alias)}/delay?url=${encodeURIComponent(target)}&timeout=${timeout}`
        );
        if (!response.ok) continue;
        const body = await response.json();
        if (Number.isFinite(body.delay)) return { delay: body.delay, target };
      } catch {
        // 换下一个目标。
      }
    }
    return null;
  }

  async selectWorkingProxy(timeoutMs = this.selectTimeoutMs) {
    if (!this.controllerPort) return null;
    const aliases = [...this.labels.keys()];
    const deadline = Date.now() + timeoutMs;
    for (const alias of aliases) {
      if (Date.now() > deadline) break;
      const result = await this.proxyDelay(alias);
      if (!result) continue;
      try {
        const response = await this.controller(`/proxies/${EGRESS_GROUP}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: alias }),
        });
        if (!response.ok) continue;
        const group = await (await this.controller(`/proxies/${EGRESS_GROUP}`)).json();
        if (group.now !== alias) continue;
        this.selectedAlias = alias;
        this.selectedName = this.labels.get(alias)?.name || alias;
        this.selectedDelay = result.delay;
        return { alias, delay: result.delay, name: this.selectedName };
      } catch {
        // 尝试下一个节点。
      }
    }
    return null;
  }

  async start(options = {}) {
    if (this.running) return this.status();
    if (!this.binary) {
      this.error = '未找到 Mihomo 核心，无法启动本地出口';
      return this.status();
    }
    const scope = options.scope || 'active';
    const requested = Array.isArray(options.ids) ? new Set(options.ids) : null;
    if (typeof this.store.waitUntilReady === 'function') await this.store.waitUntilReady();
    const nodes = this.store.nodes(scope).filter(node => !requested || requested.has(node.id));
    const { proxies, labels } = buildProxies(nodes);
    if (!proxies.length) {
      this.error = '没有可用于本地出口的节点';
      return this.status();
    }
    this.error = null;
    this.labels = labels;
    const socksPort = await freePort();
    const httpPort = await freePort();
    const controllerPort = await freePort();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vpn-egress-'));
    // select 组才会保留手动选择；url-test 会被自身测速覆盖。
    const config = {
      'log-level': 'warning',
      'allow-lan': false,
      mode: 'rule',
      'external-controller': `127.0.0.1:${controllerPort}`,
      proxies,
      'proxy-groups': [{
        name: EGRESS_GROUP,
        type: 'select',
        proxies: proxies.map(proxy => proxy.name),
      }],
      listeners: [
        { name: 'egress-socks', type: 'socks', port: socksPort, listen: this.listenHost, proxy: EGRESS_GROUP },
        { name: 'egress-http', type: 'http', port: httpPort, listen: this.listenHost, proxy: EGRESS_GROUP },
      ],
      rules: [`MATCH,${EGRESS_GROUP}`],
    };
    const configPath = path.join(dir, 'config.yaml');
    await fs.writeFile(configPath, YAML.stringify(config));
    const child = this.spawn(this.binary, ['-f', configPath, '-d', dir], { stdio: 'ignore', windowsHide: true });
    this.child = child;
    this.dir = dir;
    this.socksPort = socksPort;
    this.httpPort = httpPort;
    this.controllerPort = controllerPort;
    this.nodeCount = proxies.length;
    this.startedAt = new Date().toISOString();
    child.on('exit', () => {
      if (this.child === child && !this.stopping) {
        this.error = '本地出口核心已退出';
        this.child = null;
      }
    });
    // 等待核心就绪（默认最多 6 秒）。
    const deadline = Date.now() + this.readyTimeoutMs;
    while (Date.now() < deadline) {
      if (this.child !== child || child.exitCode !== null) break;
      try {
        const response = await this.controller('/version');
        if (response.ok) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (this.child !== child || child.exitCode !== null) {
      this.error = '本地出口核心启动失败';
      await this.stop();
      return this.status();
    }
    const selected = await this.selectWorkingProxy();
    if (!selected) this.error = '没有可用出口节点，请先测速或更换节点';
    this.logger.log(
      `[本地出口] socks5://${this.advertiseHost}:${socksPort} http://${this.advertiseHost}:${httpPort}` +
      `（${proxies.length} 个节点${selected ? `，当前 ${selected.name} ${selected.delay}ms` : ''}）`
    );
    return this.status();
  }
}

module.exports = { EgressManager, buildProxies, EGRESS_GROUP, EGRESS_CHECK_TARGETS, MAX_EGRESS_NODES };
