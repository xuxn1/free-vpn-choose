const os = require('node:os');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { cacheDir } = require('../config');

const SETTINGS_FILE = path.resolve(cacheDir || path.join(__dirname, '..', '.cache'), 'network.json');
let selectedInterface = process.env.PROBE_INTERFACE || undefined;
let directIpCache = { key: null, at: 0, ip: null, warning: null };

function physicalNamesOnWindows() {
  if (process.platform !== 'win32') return null;
  try {
    const script = "Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' } | Select-Object -ExpandProperty Name | ConvertTo-Json -Compress";
    const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 4000, windowsHide: true });
    const parsed = JSON.parse(output);
    return new Set(Array.isArray(parsed) ? parsed : [parsed]);
  } catch {
    return null;
  }
}

function listInterfaces() {
  const physical = physicalNamesOnWindows();
  return Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) => {
    const address = addresses.find(item => item.family === 'IPv4' && !item.internal);
    if (!address) return [];
    const virtual = /(vpn|tun|tap|tailscale|zerotier|wireguard|clash|mihomo|veth|vmware|hyper-v|wsl|docker)/i.test(name);
    return [{ name, address: address.address, internal: false, physical: physical ? physical.has(name) : !virtual }];
  });
}

async function initializeNetwork() {
  if (selectedInterface === undefined) {
    try {
      const settings = JSON.parse(await fs.readFile(SETTINGS_FILE, 'utf8'));
      selectedInterface = settings.interfaceName ?? null;
    } catch {
      selectedInterface = listInterfaces().find(item => item.physical)?.name || null;
    }
  }
  if (selectedInterface && !listInterfaces().some(item => item.name === selectedInterface)) {
    selectedInterface = listInterfaces().find(item => item.physical)?.name || null;
  }
}

async function setSelectedInterface(name) {
  if (name !== null && !listInterfaces().some(item => item.name === name)) throw new Error('网卡不存在或未连接');
  selectedInterface = name;
  directIpCache.at = 0;
  await fs.mkdir(path.dirname(SETTINGS_FILE), { recursive: true });
  await fs.writeFile(SETTINGS_FILE, JSON.stringify({ interfaceName: name }));
}

function selectedAddress() {
  return listInterfaces().find(item => item.name === selectedInterface)?.address || null;
}

function fetchIpFrom(url, localAddress) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      localAddress: localAddress || undefined,
      family: localAddress ? 4 : undefined,
      timeout: 6500,
      headers: { 'user-agent': 'free-vpn-choose/1.0' },
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        const ip = url.includes('cdn-cgi') ? body.match(/^ip=(.+)$/m)?.[1]?.trim() : body.trim();
        if (ip && !net.isIP(ip)) return reject(new Error('出口检查未返回 IP'));
        if (!ip) reject(new Error(`出口检查返回 ${response.statusCode}`));
        else resolve(ip);
      });
    });
    request.on('timeout', () => request.destroy(new Error('出口检查超时')));
    request.on('error', reject);
  });
}

async function fetchDirectIp(localAddress) {
  return Promise.any([
    fetchIpFrom('https://www.cloudflare.com/cdn-cgi/trace', localAddress),
    fetchIpFrom('https://ipinfo.io/ip', localAddress),
  ]).catch(() => { throw new Error('出口检查超时或连接失败'); });
}

async function getNetworkStatus() {
  const interfaces = listInterfaces();
  const address = selectedAddress();
  const key = `${selectedInterface || 'system'}:${address || ''}`;
  if (directIpCache.key !== key || Date.now() - directIpCache.at > (directIpCache.ip ? 60000 : 10000)) {
    try {
      directIpCache = { key, at: Date.now(), ip: await fetchDirectIp(address), warning: null };
    } catch (error) {
      directIpCache = { key, at: Date.now(), ip: null, warning: error.message };
    }
  }
  const vpnDetected = interfaces.some(item => !item.physical && /(vpn|tun|tap|tailscale|wireguard|clash|mihomo)/i.test(item.name));
  const warning = directIpCache.warning
    ? `无法验证指定网卡的直连出口：${directIpCache.warning}`
    : vpnDetected ? '发现活动 VPN 网卡；请核对下方出口 IP 是否为物理网络的公网 IP。' : null;
  return { interfaces, selectedInterface: selectedInterface || null, directIp: directIpCache.ip, warning };
}

module.exports = { initializeNetwork, listInterfaces, getNetworkStatus, setSelectedInterface, getSelectedInterface: () => selectedInterface || null };
