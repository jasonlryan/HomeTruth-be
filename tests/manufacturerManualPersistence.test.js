const test = require('node:test');
const assert = require('node:assert/strict');
const createService = require('../services/homeItemService');

function fixture() {
  let access = 'manage';
  let checks = 0;
  const row = { id: 2, property_id: 1001, created_by_user_id:7, version: 1, record: { identity: { brand: 'Bosch', model: 'WAN28201GB' } } };
  const link = { brand: 'Bosch', model: 'WAN28201GB', sourceUrl: 'https://www.bosch-home.co.uk/en/product/WAN28201GB', manualUrl: 'https://media3.bsh-group.com/Documents/9001441974_A.pdf' };
  const service = createService({
    Item: { findOne: async ({where}) => where.id === 2 && where.property_id === 1001 ? row : null,
      update: async (changes, {where}) => { assert.equal(where.version, row.version); Object.assign(row, changes); return [1]; } },
    Person: { findOne: async () => access ? { id:1, relationship_status:'active', permission_level: access, access_revision:1 } : null },
    householdModels:{LegacyAccess:{findOne:async()=>null},Audience:{findOne:async()=>null}},
    resolveManufacturerManual: async () => { checks++; return link; },
    // Any accidental evidence write/import would fail: no document/vector dependencies exist.
  });
  return {service, row, link, checks: () => checks, access: value => { access = value; }};
}

test('fresh link check is read-only; explicit registration changes item only and replay reuses it', async () => {
  const f = fixture();
  assert.deepEqual(await f.service.manufacturerManual(7,1001,2), {registered:false,link:f.link});
  assert.equal(f.row.version,1);
  assert.equal(f.row.record.manufacturerManualLink,undefined);
  const confirmation = {confirmed:true,itemVersion:1,manualUrl:f.link.manualUrl};
  assert.equal((await f.service.manufacturerManual(7,1001,2,confirmation)).registered,true);
  assert.equal(f.row.version,2);
  const checks = f.checks();
  await f.service.manufacturerManual(7,1001,2,confirmation);
  assert.equal((await f.service.manufacturerManual(7,1001,2)).registered,true);
  assert.equal(f.checks(),checks);
  assert.equal(f.row.version,2);
});

test('registered reuse revalidates home access and changed identity invalidates reference', async () => {
  const f = fixture();
  await f.service.manufacturerManual(7,1001,2,{confirmed:true,itemVersion:1,manualUrl:f.link.manualUrl});
  f.access(null);
  await assert.rejects(f.service.manufacturerManual(7,1001,2), {statusCode:404});
  f.access('read');
  await assert.rejects(f.service.manufacturerManual(7,1001,2,{confirmed:true,itemVersion:2,manualUrl:f.link.manualUrl}), {statusCode:403});
  f.access('manage');
  f.row.record.identity.model = 'W100';
  assert.equal((await f.service.manufacturerManual(7,1001,2)).registered,false);
});
