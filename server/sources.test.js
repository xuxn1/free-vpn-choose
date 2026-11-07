const assert = require('node:assert/strict');
const test = require('node:test');
const { activeFiles, legacyFiles, extractLinks } = require('./sources');

test('tracks the current and historical subscription files without overlap', () => {
  assert.equal(activeFiles.length, 63);
  assert.equal(legacyFiles.length, 48);
  assert.equal(new Set([...activeFiles, ...legacyFiles]).size, 111);
  assert.ok(activeFiles.includes('26.2.txt'));
  assert.ok(legacyFiles.includes('1.26.txt'));
  assert.ok(legacyFiles.includes('vpn.txt'));
});

test('extracts only share links from plaintext subscriptions', () => {
  const text = '# source\r\nvless://id@example.com:443#One\r\n\r\nvmess://abc\nhttps://example.com\nhy2://password@example.com:443#Two';
  assert.deepEqual(extractLinks(text), [
    'vless://id@example.com:443#One',
    'vmess://abc',
    'hy2://password@example.com:443#Two',
  ]);
});
