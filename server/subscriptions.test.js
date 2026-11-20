const assert = require('node:assert/strict');
const test = require('node:test');
const YAML = require('yaml');
const { parseSubscription, MAX_SUBSCRIPTION_BYTES } = require('./subscriptions');

const first = 'vless://uuid@203.0.113.1:443?type=ws&security=tls&path=%2Fproxy#First';
const second = 'trojan://password@198.51.100.2:443#Second';

test('custom plaintext subscriptions deduplicate links and skip malformed or unrelated entries', () => {
  const nodes = parseSubscription(`\ufeff# source\r\n${first}\r\n${second}\n${first}\nvless://uuid@host:bad\nhttps://example.com`, 'My feed');
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].link, first);
  assert.equal(nodes[0].source, 'My feed');
  assert.equal(nodes[0].legacy, false);
  assert.deepEqual(nodes[0].tests, { google: null, telegram: null, cloudflare: null });
});

test('custom subscriptions decode standard and URL-safe Base64 with wrapped lines and no padding', () => {
  const body = `${first}\n${second}`;
  const standard = Buffer.from(body).toString('base64').match(/.{1,27}/g).join('\r\n');
  const urlSafe = Buffer.from(body).toString('base64url');
  assert.deepEqual(parseSubscription(standard).map(node => node.link), [first, second]);
  assert.deepEqual(parseSubscription(urlSafe).map(node => node.link), [first, second]);
});

test('custom Clash subscriptions retain complete individual proxy settings and ignore global settings', () => {
  const proxy = {
    name: '🇯🇵 Tokyo', type: 'vless', server: '203.0.113.8', port: '443', uuid: 'uuid', tls: true,
    network: 'ws', 'ws-opts': { path: '/vpn', headers: { Host: 'cdn.example.com' } },
    'reality-opts': { 'public-key': 'public', 'short-id': 'abcd' },
  };
  const body = YAML.stringify({ 'mixed-port': 9999, rules: ['MATCH,REJECT'], proxies: [proxy] });
  const [node] = parseSubscription(body, 'Clash feed');
  assert.equal(node.host, '203.0.113.8');
  assert.equal(node.port, 443);
  assert.equal(node.country, 'JP');
  assert.equal(node.protocol, 'vless');
  assert.equal(node.link, null);
  assert.equal(node.source, 'Clash feed');
  assert.deepEqual(node.clashProxy, { ...proxy, port: 443 });
  assert.equal(node.clashProxy.rules, undefined);
  const reordered = Object.fromEntries(Object.entries(proxy).reverse());
  assert.equal(parseSubscription(YAML.stringify({ proxies: [reordered] }))[0].id, node.id);
  assert.equal(parseSubscription(Buffer.from(body).toString('base64'))[0].id, node.id);
  assert.equal(parseSubscription(JSON.stringify({ proxies: [proxy] }))[0].id, node.id);
});

test('custom Clash subscriptions normalize Hysteria2 and discard entries without connection fields', () => {
  const nodes = parseSubscription(YAML.stringify({ proxies: [
    { type: 'hy2', server: '198.51.100.8', port: 443, password: 12345 },
    { type: 'ss', name: 'No password', server: '198.51.100.9', port: 443, cipher: 'aes-128-gcm' },
    { type: 'direct', name: 'DIRECT' },
    { type: 'trojan', name: 'Bad port', server: '198.51.100.9', port: 70000, password: 'secret' },
    { type: 'trojan', name: 'Boolean port', server: '198.51.100.9', port: true, password: 'secret' },
    null,
  ] }));
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].protocol, 'hy2');
  assert.equal(nodes[0].clashProxy.type, 'hysteria2');
  assert.equal(nodes[0].clashProxy.password, '12345');
});

test('custom subscription parsing rejects empty, HTML, malformed, unsupported and oversized input', () => {
  for (const text of ['', ' ', '<html>Access denied</html>', 'proxies: [', 'proxies: []', 'proxies: &a [*a]', 'vmess://not-json', 'https://example.com/sub']) {
    assert.throws(() => parseSubscription(text));
  }
  assert.throws(() => parseSubscription('a'.repeat(MAX_SUBSCRIPTION_BYTES + 1)), /10 MB/);
});
