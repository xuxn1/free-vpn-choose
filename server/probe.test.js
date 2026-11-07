const assert = require('node:assert/strict');
const test = require('node:test');
const { probeLink } = require('./probe');

test('probe-only names preserve VLESS query parameters', () => {
  const original = 'vless://uuid@example.com:443?security=tls&type=ws&path=%2Fproxy#Old';
  const renamed = probeLink(original, 'p_123');
  assert.equal(renamed, 'vless://uuid@example.com:443?security=tls&type=ws&path=%2Fproxy#p_123');
  assert.equal(original.endsWith('#Old'), true);
});

test('VMess probe-only names change ps without changing its connection fields', () => {
  const data = { ps: 'Original', add: 'example.com', port: '443', id: 'uuid', net: 'ws' };
  const original = `vmess://${Buffer.from(JSON.stringify(data)).toString('base64')}`;
  const renamed = JSON.parse(Buffer.from(probeLink(original, 'p_456').slice(8), 'base64').toString('utf8'));
  assert.deepEqual(renamed, { ...data, ps: 'p_456' });
});
