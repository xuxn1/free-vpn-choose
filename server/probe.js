const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const YAML = require('yaml');
const { mapLimited } = require('./sources');
const { getSelectedInterface } = require('./network');

const TARGETS = {
  google: 'https://www.google.com/generate_204',
  telegram: 'https://web.telegram.org/',
  cloudflare: 'https://www.cloudflare.com/cdn-cgi/trace',
};
const PLATFORM = {
  'win32-x64': 'windows-amd64',
  'win32-arm64': 'windows-arm64',
  'linux-x64': 'linux-amd64',
  'linux-arm64': 'linux-arm64',
  'darwin-x64': 'darwin-amd64',
  'darwin-arm64': 'darwin-arm64',
};

function unpackAsarPath(value) {
  return value.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

async function findMihomo() {
  if (process.env.MIHOMO_PATH) {
    const binary = unpackAsarPath(process.env.MIHOMO_PATH);
    await fs.access(binary);
    return binary;
  }
  const platform = PLATFORM[`${process.platform}-${process.arch}`];
  if (!platform) return null;
  try {
    const binary = unpackAsarPath(require(`@pkgship/mihomo-${platform}`));
    await fs.access(binary);
    return binary;
  } catch {
    return null;
  }
}

function probeLink(link, name) {
  if (link.startsWith('vmess://')) {
    try {
      const data = JSON.parse(Buffer.from(link.slice(8).split('#', 1)[0], 'base64').toString('utf8'));
      data.ps = name;
      return `vmess://${Buffer.from(JSON.stringify(data)).toString('base64')}`;
    } catch {
      return null;
    }
  }
  return `${link.split('#', 1)[0]}#${encodeURIComponent(name)}`;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

class ProbeManager {
  constructor(store, serverPort) {
    this.store = store;
    this.serverPort = serverPort;
    this.binary = null;
    this.testing = false;
    this.progress = { done: 0, total: 0 };
    this.error = null;
    this.feed = null;
    this.stopRequested = false;
    this.mode = 'quick';
    this.child = null;
    this.runPromise = null;
    this.abortController = null;
    this.closed = false;
    this.onComplete = null;
    this.completion = null;
    this.resolveCompletion = null;
  }

  async initialize() {
    this.binary = await findMihomo();
  }

  get probeAvailable() { return Boolean(this.binary); }
  get probeMessage() {
    return this.binary
      ? '通过 Mihomo 连接节点并请求目标网站；请核对测速出口网卡及公网 IP。'
      : '未找到 Mihomo 核心。运行 npm install，或设置 MIHOMO_PATH 指向可执行文件。';
  }

  feedFor(token) {
    return this.feed?.token === token ? this.feed.body : null;
  }

  stop() { this.stopRequested = true; }

  async close() {
    this.closed = true;
    this.stop();
    this.abortController?.abort();
    this.child?.kill();
    await this.runPromise;
  }

  start(nodes, target = 'all', mode = 'quick') {
    if (this.closed) throw new Error('测速服务已关闭');
    if (this.testing) throw new Error('已有测速任务正在运行');
    if (!this.binary) throw new Error(this.probeMessage);
    if (target !== 'all' && !TARGETS[target]) throw new Error('未知测速目标');
    if (!['quick', 'accurate'].includes(mode)) throw new Error('未知测速模式');
    if (!nodes.length) throw new Error('没有可测速的节点');
    this.testing = true;
    this.stopRequested = false;
    this.mode = mode;
    this.abortController = new AbortController();
    this.error = null;
    this.completion = new Promise(resolve => { this.resolveCompletion = resolve; });
    const targets = target === 'all' ? Object.keys(TARGETS) : [target];
    this.progress = { done: 0, total: nodes.length * targets.length };
    for (const node of nodes) {
      for (const key of targets) this.setResult(node.id, key, { status: 'testing', latency: null, checkedAt: null });
    }
    this.runPromise = this.run(nodes, targets).catch(error => {
      this.error = error.message;
    }).finally(() => {
      this.testing = false;
      this.feed = null;
      const resolve = this.resolveCompletion;
      this.resolveCompletion = null;
      this.completion = null;
      if (resolve) resolve();
      if (this.onComplete) this.onComplete({ nodes, targets, error: this.error });
    });
  }

  // 供节点工厂等待本轮测速结束（onComplete 仍是单播回调，保持向后兼容）。
  async waitForCompletion() {
    if (this.testing && this.completion) await this.completion;
  }

  setResult(id, target, result) {
    const node = this.store.nodeById.get(id);
    if (node) node.tests[target] = result;
    this.store.version += 1;
  }

  async run(nodes, targets) {
    for (let i = 0; i < nodes.length && !this.stopRequested; i += 80) {
      const batch = nodes.slice(i, i + 80);
      try {
        await this.runBatch(batch, targets);
      } catch (error) {
        if (this.stopRequested) break;
        this.error = error.message;
        for (const node of batch) {
          for (const key of targets) {
            this.setResult(node.id, key, { status: 'failed', latency: null, checkedAt: new Date().toISOString(), error: '测速核心无法启动或读取订阅' });
            this.progress.done += 1;
          }
        }
      }
    }
    if (this.stopRequested) {
      for (const node of nodes) {
        for (const key of targets) {
          if (this.store.nodeById.get(node.id)?.tests[key]?.status === 'testing') {
            this.setResult(node.id, key, null);
          }
        }
      }
    }
  }

  async runBatch(nodes, targets) {
    const named = nodes.map(node => ({ node, name: `p_${node.id.slice(0, 20)}`, native: node.clashProxy,
      link: typeof node.link === 'string' ? probeLink(node.link, `p_${node.id.slice(0, 20)}`) : null }));
    const valid = named.filter(item => item.link);
    const native = named.filter(item => item.native);
    if (!valid.length && !native.length) {
      for (const item of named) {
        for (const key of targets) {
          this.setResult(item.node.id, key, { status: 'unsupported', latency: null, checkedAt: new Date().toISOString() });
          this.progress.done += 1;
        }
      }
      return;
    }
    if (this.stopRequested) return;
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vpn-probe-'));
    let child;
    try {
      const controllerPort = await freePort();
      const token = crypto.randomBytes(18).toString('hex');
      const secret = crypto.randomBytes(18).toString('hex');
      this.feed = valid.length ? { token, body: `${valid.map(item => item.link).join('\n')}\n` } : null;
      const config = {
        'log-level': 'warning',
        'allow-lan': false,
        mode: 'rule',
        'external-controller': `127.0.0.1:${controllerPort}`,
        secret,
        proxies: native.map(item => ({ ...structuredClone(item.native), name: item.name })),
        'proxy-providers': valid.length ? {
          batch: {
            type: 'http',
            url: `http://127.0.0.1:${this.serverPort}/api/internal/probe/${token}`,
            path: './providers/batch.yaml',
            interval: 3600,
            'health-check': { enable: false, url: TARGETS.google, interval: 3600 },
          },
        } : {},
        'proxy-groups': [{ name: 'PROBE', type: 'select', ...(valid.length ? { use: ['batch'] } : {}), ...(native.length ? { proxies: native.map(item => item.name) } : {}) }],
        rules: ['MATCH,DIRECT'],
      };
      if (getSelectedInterface()) config['interface-name'] = getSelectedInterface();
      const configPath = path.join(tempDir, 'config.yaml');
      await fs.writeFile(configPath, YAML.stringify(config));
      if (this.stopRequested) return;
      child = spawn(this.binary, ['-f', configPath, '-d', tempDir], { stdio: 'ignore', windowsHide: true });
      this.child = child;
      let spawnError;
      child.on('error', error => { spawnError = error; });
      const base = `http://127.0.0.1:${controllerPort}`;
      const headers = { authorization: `Bearer ${secret}` };
      const request = async (route, timeout = 9000) => {
        const response = await fetch(`${base}${route}`, {
          headers,
          signal: AbortSignal.any([AbortSignal.timeout(timeout), this.abortController?.signal].filter(Boolean)),
        });
        const body = await response.json().catch(() => ({}));
        return { response, body };
      };
      let available = new Set();
      let providerReady = valid.length === 0;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (this.stopRequested) return;
        if (spawnError) throw spawnError;
        if (child.exitCode !== null) throw new Error('Mihomo 进程提前退出');
        try {
          if (native.length) {
            const { response, body } = await request('/proxies', 1200);
            if (response.ok && body.proxies) {
              for (const item of native) if (body.proxies[item.name]) available.add(item.name);
            }
          }
          if (valid.length) {
            const { response, body } = await request('/providers/proxies/batch', 1200);
            if (response.ok && Array.isArray(body.proxies) && body.proxies.length) {
              providerReady = true;
              for (const item of body.proxies) available.add(item.name);
            }
          }
          if (available.size && providerReady && native.every(item => available.has(item.name))) break;
        } catch {
          // Provider startup is asynchronous.
        }
        if (!this.stopRequested) await delay(250);
      }
      if (!available.size) throw new Error('Mihomo 未能读取测试订阅');
      await mapLimited(named, this.mode === 'accurate' ? 2 : 4, async item => {
        for (const key of targets) {
          if (this.stopRequested) return;
          const checkedAt = new Date().toISOString();
          let result;
          if (!available.has(item.name)) {
            result = { status: 'unsupported', latency: null, checkedAt, error: '节点格式未被 Mihomo 识别' };
          } else {
            const samples = this.mode === 'accurate' ? 3 : 1;
            const delays = [];
            let lastError = null;
            for (let sample = 0; sample < samples && !this.stopRequested; sample += 1) {
              try {
                const route = item.native
                  ? `/proxies/${encodeURIComponent(item.name)}/delay?url=${encodeURIComponent(TARGETS[key])}&timeout=7000`
                  : `/providers/proxies/batch/${encodeURIComponent(item.name)}/healthcheck?url=${encodeURIComponent(TARGETS[key])}&timeout=7000`;
                const { response, body } = await request(route, 10000);
                if (response.ok && Number.isFinite(body.delay)) delays.push(body.delay);
                else lastError = body.message || `HTTP ${response.status}`;
              } catch (error) {
                lastError = error.name === 'TimeoutError' ? '超时' : error.message;
              }
            }
            const enough = delays.length >= (this.mode === 'accurate' ? 2 : 1);
            delays.sort((a, b) => a - b);
            result = enough
              ? { status: 'ok', latency: delays[Math.floor(delays.length / 2)], checkedAt, samples, successes: delays.length }
              : { status: delays.length ? 'unstable' : 'failed', latency: null, checkedAt, samples, successes: delays.length, error: lastError || '多次请求失败' };
          }
          this.setResult(item.node.id, key, result);
          this.progress.done += 1;
        }
      });
    } finally {
      child?.kill();
      if (this.child === child) this.child = null;
      this.feed = null;
      if (path.dirname(tempDir) === os.tmpdir() && path.basename(tempDir).startsWith('vpn-probe-')) {
        await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
      }
    }
  }
}

module.exports = { ProbeManager, findMihomo, probeLink, TARGETS };
