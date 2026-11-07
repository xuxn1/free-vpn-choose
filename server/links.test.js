const assert = require('node:assert/strict');
const test = require('node:test');
const YAML = require('yaml');
const { parseLink, toClashProxy, exportClash } = require('./links');

test('parses a real upstream VLESS URI and repairs its HTML-escaped separators', () => {
  const raw = 'vless://05dc09d5-5c56-454b-a34e-6ef743d91e1a@netherland.boot-lee.ru:8443?security=reality&amp;encryption=none&amp;pbk=3JGwSDrfkiCPdU3rvQP5m0z4Ag_UB_2w8Qq3VMXmo28&amp;type=tcp&amp;flow=xtls-rprx-vision&amp;sni=yandex.ru#\u{1F1F3}\u{1F1F1} NL';
  const node = parseLink(raw, 'vpn.txt', true);
  assert.equal(node.host, 'netherland.boot-lee.ru');
  assert.equal(node.port, 8443);
  assert.equal(node.country, 'NL');
  assert.equal(node.ip, null);
  assert.equal(node.link, raw.replace(/&amp;/g, '&'));
  assert.equal(node.legacy, true);
  assert.deepEqual(node.tests, { google: null, telegram: null, cloudflare: null });
  assert.equal(toClashProxy(node).type, 'vless');
  assert.equal(toClashProxy(node)['reality-opts']['public-key'], '3JGwSDrfkiCPdU3rvQP5m0z4Ag_UB_2w8Qq3VMXmo28');
  assert.equal(parseLink(raw, 'other.txt').id, node.id);
});

test('parses VMess JSON Base64 and exports WebSocket transport', () => {
  const data = { v: '2', ps: 'US Chicago', add: '203.0.113.4', port: '443', id: '12345678-1234-1234-1234-123456789abc', aid: '0', net: 'ws', host: 'cdn.example.com', path: '/proxy', tls: 'tls', sni: 'cdn.example.com' };
  const node = parseLink(`vmess://${Buffer.from(JSON.stringify(data)).toString('base64')}`, 'source.txt');
  assert.equal(node.host, '203.0.113.4');
  assert.equal(node.ip, '203.0.113.4');
  assert.equal(node.protocol, 'vmess');
  assert.deepEqual(toClashProxy(node)['ws-opts'], { path: '/proxy', headers: { Host: 'cdn.example.com' } });
});

test('parses both Shadowsocks encodings and rejects mislabeled credentials for Clash', () => {
  const userInfo = Buffer.from('aes-256-gcm:secret').toString('base64url');
  const sip = parseLink(`ss://${userInfo}@198.51.100.2:8388#SS`, 'source.txt');
  const legacy = parseLink(`ss://${Buffer.from('aes-256-gcm:secret@198.51.100.2:8388').toString('base64')}#SS`, 'source.txt');
  assert.equal(sip.host, '198.51.100.2');
  assert.equal(toClashProxy(sip).password, 'secret');
  assert.equal(toClashProxy(legacy).cipher, 'aes-256-gcm');
  const bad = parseLink('ss://ee714925-bdb2-49ea-ace5-9acab37242ac@198.51.100.2:443?security=reality#bad', 'source.txt');
  assert.ok(bad);
  assert.equal(toClashProxy(bad), null);
});

test('supports HY2 and omits complex links from Clash output', () => {
  const hy2 = parseLink('hy2://password@vpn.example.com:443/?sni=vpn.example.com#HK', 'source.txt');
  const complex = parseLink('vless://12345678-1234-1234-1234-123456789abc@vpn.example.com:443?type=xhttp&security=tls#HK', 'source.txt');
  assert.equal(hy2.protocol, 'hy2');
  assert.equal(toClashProxy(hy2).type, 'hysteria2');
  assert.equal(toClashProxy(complex), null);
  const result = exportClash([hy2, complex]);
  assert.equal(result.included, 1);
  assert.equal(result.omitted, 1);
  assert.equal(YAML.parse(result.content).proxies[0].password, 'password');
});

test('recognized but malformed links remain copyable; unsupported lines are skipped', () => {
  assert.equal(parseLink('# source comment', 'source.txt'), null);
  const malformed = parseLink('vless://uuid@host:notaport#Example', 'source.txt');
  assert.equal(malformed.invalid, true);
  assert.equal(malformed.name, 'Example');
  assert.equal(malformed.link, 'vless://uuid@host:notaport#Example');
  assert.equal(toClashProxy(malformed), null);
  assert.equal(parseLink('hysteria://password@host:443', 'source.txt'), null);
});
