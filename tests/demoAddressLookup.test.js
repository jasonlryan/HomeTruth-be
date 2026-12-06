const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { lookupAddresses } = require('../services/demoAddressLookup');
const { assertDemoTarget } = require('../scripts/investor-demo/target');

test('fixture address projection is stable, allowlisted, and supports compact postcodes and sibling flats', () => {
  const result = lookupAddresses('BN12FG');
  assert.equal(result.truncated, false);
  assert.deepEqual(result.matches.map(row => row.id), ['demo-brighton:1']);
  assert.deepEqual(lookupAddresses(' bn1 2fg '), result);
  assert.deepEqual(lookupAddresses('12 REGENCY'), result);
  assert.deepEqual(lookupAddresses('12 Regency BN12FG'), result);
  assert.deepEqual(lookupAddresses('12 BN1 2FG'), result);
  assert.equal(lookupAddresses('12a Regency').matches.length, 0);
  assert.deepEqual(lookupAddresses('BN11ZZ').matches.map(row => row.id), ['demo-brighton:sibling-flat-1', 'demo-brighton:sibling-flat-2']);
  for (const row of result.matches) assert.deepEqual(Object.keys(row), ['id', 'address', 'postcode']);
  assert.equal(lookupAddresses('Flat 1 10 Demo Crescent').matches.length, 1);
  assert.equal(lookupAddresses('Flat 1 10 Demo Crescent').matches[0].id, 'demo-brighton:sibling-flat-1');
  for (const q of ['Flat 10, 10 Demo Crescent', 'Flat 10 Demo Crescent', 'Flat 1a 10 Demo Crescent', 'Flat, 10 Demo Crescent', 'Flat', 'Unit 10 Demo Crescent', 'Flat 1, 1 Demo Crescent', 'Flat 1, 2 Demo Crescent', 'Flat 2, 1 Demo Crescent', 'Flat 1, 1 Demo Crescent BN11ZZ', 'Flat 1, 11 Demo Crescent']) {
    assert.deepEqual(lookupAddresses(q), { matches: [], truncated: false }, q);
  }
  assert.equal(lookupAddresses('Unit 1 10 Demo Crescent').matches[0].id, 'demo-brighton:sibling-flat-1');
});
test('bounded results, invalid input and no-match behavior', () => {
  assert.equal(lookupAddresses('Brighton').matches.length, 20);
  assert.equal(lookupAddresses('Brighton').truncated, true);
  for (const q of [undefined, '', '  ', 'ab', '!!!', 'xx-no-such-address']) {
    assert.deepEqual(lookupAddresses(q), { matches: [], truncated: false });
  }
  for (const q of [[], {}, ['Regency'], 'a'.repeat(161)]) assert.throws(() => lookupAddresses(q), { status: 400 });
});

function route(environment) {
  const middleware = [], routes = new Map();
  const router = { use: (url, handler) => { assert.equal(url, '/address-lookup'); middleware.push(handler); }, get: (url, handler) => routes.set(url, handler) };
  const sandbox = { module: { exports: {} }, process: { env: environment }, require: name => {
    if (name === 'express') return { Router: () => router };
    if (name === '../scripts/investor-demo/target') return { assertDemoTarget };
    if (name === '../services/demoAddressLookup') return { lookupAddresses };
    throw Error('Unexpected dependency ' + name);
  }};
  vm.runInNewContext(fs.readFileSync(require.resolve('../routes/demoAddressLookupRoutes'), 'utf8'), sandbox);
  return { middleware, routes };
}
const demo = { DB_HOST: '127.0.0.1', DB_NAME: 'hometruth_investor_demo', DB_USER: 'investor_demo', DB_PORT: '3360', DB_PASSWORD: 'synthetic' };
test('demo route fails closed without database dependencies or access grants', () => {
  for (const env of [{}, { ...demo, NODE_ENV: 'production' }, { ...demo, DB_NAME: 'hometruth' }, { ...demo, DB_HOST: 'remote' }]) {
    let status;
    route(env).middleware[0]({}, { sendStatus: value => { status = value; } }, () => assert.fail('Gate opened'));
    assert.equal(status, 404);
  }
  const { middleware, routes } = route(demo);
  let next = false, cache;
  middleware[0]({}, { set: (key, value) => { cache = [key, value]; } }, () => { next = true; });
  assert.equal(next, true);
  assert.deepEqual(cache, ['Cache-Control', 'no-store']);
  let payload, status;
  const response = { json: value => { payload = value; }, status: value => { status = value; return response; } };
  routes.get('/address-lookup')({ query: { q: 'BN12FG' } }, response);
  assert.equal(payload.matches.length, 1);
  routes.get('/address-lookup')({ query: { q: [] } }, response);
  assert.equal(status, 400);
  assert.match(payload.error, /q must be a string/);
});

test('every fixture and sibling full address with postcode roundtrips to its stable selection id', () => {
  const rows = require('../scripts/investor-demo/fixtures/brighton-addresses.json').map(row => ({ ...row, id: `demo-brighton:${row.id}` }));
  for (const flat of [1, 2]) rows.push({ id: `demo-brighton:sibling-flat-${flat}`, address: `Flat ${flat}, 10 Demo Crescent, Brighton`, postcode: 'BN1 1ZZ' });
  assert.equal(rows.length, 1002);
  for (const row of rows) {
    for (const q of [row.address, `${row.address} ${row.postcode}`, `${row.address} ${row.postcode.replace(/ /g, '')}`]) {
      assert.ok(lookupAddresses(q).matches.some(match => match.id === row.id), `${row.id}: ${q}`);
    }
  }
});
