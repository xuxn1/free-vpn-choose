const assert = require('node:assert/strict');
const test = require('node:test');
const { IpLibrary, parseCidr, ipToInt, intToIp, regionLabel, normalizeHostPort, parsePreferredText } = require('./ip-library');

function response(body, type = 'text') {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => body,
    json: async () => JSON.parse(body),
    type,
  };
}

function dohAnswer(records) {
  return response(JSON.stringify({ Status: 0, Answer: records }));
}

function stubFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    for (const [pattern, handler] of routes) {
      if (String(url).includes(pattern)) return handler(String(url));
    }
    throw new Error(`unexpected request: ${url}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('CIDR 与地址工具函数', () => {
  assert.deepEqual(parseCidr('104.16.0.0/13'), { start: ipToInt('104.16.0.0'), end: ipToInt('104.23.255.255') });
  assert.equal(parseCidr('not-a-cidr'), null);
  assert.equal(parseCidr('104.16.0.0/40'), null);
  assert.equal(intToIp(ipToInt('1.2.3.4')), '1.2.3.4');
  assert.equal(ipToInt('256.1.1.1'), null);
  assert.equal(regionLabel('proxyip.cmliussss.net'), 'global');
  assert.equal(regionLabel('proxyip.hk.cmliussss.net'), 'hk');
  assert.deepEqual(normalizeHostPort('1.2.3.4:8443'), ['1.2.3.4', 8443]);
  assert.deepEqual(normalizeHostPort('[2001:db8::1]:443'), ['2001:db8::1', 443]);
  assert.deepEqual(normalizeHostPort('proxyip.test'), ['proxyip.test', 443]);
  assert.equal(normalizeHostPort('bad host:443'), null);
  assert.deepEqual(parsePreferredText('104.16.1.1:443\n8.8.8.8:8443\n'), [{ ip: '104.16.1.1', port: 443 }, { ip: '8.8.8.8', port: 8443 }]);
});

test('刷新 IP 库：CIDR、TXT 反代池、优选 API 与地区分组', async () => {
  let clock = 1000;
  const fetchImpl = stubFetch([
    ['CF-CIDR.txt', () => response('104.16.0.0/13\n# comment\n172.64.0.0/13\n')],
    ['type=TXT', () => dohAnswer([
      { type: 5, data: 'proxyip.hk.test.' },
      { type: 16, data: '"proxyip.hk.test:443,104.17.1.1"', TTL: 300 },
    ])],
    ['type=A', () => dohAnswer([
      { type: 1, data: '104.16.5.5', TTL: 300 },
      { type: 1, data: '172.64.9.9', TTL: 300 },
    ])],
    ['pref.test', () => response(Buffer.from('104.16.7.7:443\n8.8.8.8:8443\n').toString('base64'))],
  ]);
  const library = new IpLibrary({
    fetchImpl,
    now: () => clock,
    ttlMs: 60_000,
    cfCidrUrl: 'https://cf.test/CF-CIDR.txt',
    dohProviders: ['https://doh.test/resolve'],
    proxyDomains: ['proxyip.hk.test'],
    preferredUrls: ['https://pref.test/list.txt'],
  });
  const status = await library.refresh();
  assert.equal(status.entry.ranges, 2);
  assert.equal(status.entry.error, null);
  assert.equal(status.proxy.total, 3);
  assert.equal(status.proxy.regions[0].region, 'hk');
  assert.equal(status.proxy.regions[0].count, 3);
  assert.equal(status.preferred.count, 1);
  assert.equal(library.isCloudflareIP('104.16.1.1'), true);
  assert.equal(library.isCloudflareIP('8.8.8.8'), false);
  const sample = library.sampleEntry(10);
  assert.equal(sample.length, 10);
  assert.ok(sample.every(item => library.isCloudflareIP(item.ip)));
  assert.ok(sample.every(item => [443, 2053, 2083, 2087, 2096, 8443].includes(item.port)));
  const entry = library.entryAddresses(3);
  assert.deepEqual(entry[0], { ip: '104.16.7.7', port: 443 });
  assert.equal(library.proxyAddresses({ region: 'hk', limit: 2 }).length, 2);

  const callCount = fetchImpl.calls.length;
  clock += 1000;
  await library.refresh();
  assert.equal(fetchImpl.calls.length, callCount, 'TTL 内应命中缓存');
  await library.refresh({ force: true });
  assert.ok(fetchImpl.calls.length > callCount, 'force 必须重新拉取');
});

test('CIDR 拉取失败时回退内置 CF 段并记录错误', async () => {
  const fetchImpl = stubFetch([]);
  const library = new IpLibrary({
    fetchImpl,
    cfCidrUrl: 'https://cf.test/CF-CIDR.txt',
    dohProviders: ['https://doh.test/resolve'],
  });
  const status = await library.refresh();
  assert.equal(status.entry.ranges, 20);
  assert.match(status.entry.error, /CF-CIDR 拉取失败|内置/);
  assert.equal(library.isCloudflareIP('104.16.1.1'), true);
});

test('DoH provider 失败后自动切换备用', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    if (String(url).includes('bad.test')) throw new Error('provider down');
    if (String(url).includes('type=TXT')) return dohAnswer([{ type: 16, data: '"104.17.2.2:443"', TTL: 60 }]);
    return dohAnswer([]);
  };
  const library = new IpLibrary({
    fetchImpl,
    cfCidrUrl: 'https://cf.test/CF-CIDR.txt',
    dohProviders: ['https://bad.test/resolve', 'https://doh.test/resolve'],
    proxyDomains: ['proxyip.hk.test'],
  });
  const status = await library.refresh();
  assert.equal(status.proxy.total, 1);
  assert.ok(calls.some(url => url.includes('bad.test')));
  assert.ok(calls.some(url => url.includes('doh.test')));
});
