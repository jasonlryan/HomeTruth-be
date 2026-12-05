'use strict';
// Disposable HTTP contract exercise. Never imported by server.js; no database,
// migration, JWT or production-route claim. Ephemeral loopback port only.
const http = require('node:http');
const assert = require('node:assert/strict');
const { validateAssociation, readAssociations, replayReceipt, ContractError } = require('../../services/concernAssociationContract');
async function exercise() {
  const context = { principalId: 7, now: new Date('2026-12-05T12:00:00Z'), relationship: { user_id: 7, property_id: 1, permission_level: 'contribute', relationship_status: 'active' }, concern: { id: 'staining', propertyId: 1 }, source: { id: 4, propertyId: 1, readable: true, version: 'v1', digest: 'a'.repeat(64), page: 2, start: 0, end: 20, text: 'Resealed gutter joint', sourceDate: '2026-02-12' } };
  const input = { propertyId: 1, concernId: 'staining', passage: { sourceId: 4, version: 'v1', digest: 'a'.repeat(64), page: 2, start: 0, end: 20 }, kind: 'recorded_work', assertion: 'Contractor recorded local resealing.', basis: 'Invoice identifies the reviewed finding.', decision: 'confirmed', eventDate: '2026-02-11', author: { status: 'unknown' }, expectedRevision: 0, idempotencyKey: 'create-1' };
  let stored; let withdraw = false;
  const retries = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      let result;
      if (req.method === 'POST' && req.url === '/contract/associations') {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw); const key = body.idempotencyKey;
        const retry = retries.get(key);
        if (retry) {
          if (retry.raw !== raw) throw new ContractError('idempotency_conflict', 409);
          result = replayReceipt(body, { ...context, prior: stored }, retry.result);
        } else {
          result = validateAssociation(body, { ...context, prior: stored });
          stored = result; retries.set(key, { raw, result });
        }
      } else if (req.method === 'GET' && req.url === '/contract/account') {
        let reads = 0;
        result = await readAssociations({ principalId: 7, propertyId: 1, concernId: 'staining', associationIds: [1], resolve: async () => ({ ...context, source: { ...context.source, readable: !(withdraw && ++reads === 2) }, association: stored }) });
      } else throw new ContractError('not_found', 404);
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(error.statusCode || 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: error.code || 'internal_error' }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    async function call(label, body, status, code) {
      const response = await fetch(url + (body ? '/contract/associations' : '/contract/account'), body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
      const data = await response.json(); assert.equal(response.status, status); if (code) assert.equal(data.error, code);
      console.log(JSON.stringify({ label, status: response.status, data })); return data;
    }
    for (const [label, patch, status, code] of [
      ['unknown kind', { kind: 'resolved' }, 422, 'invalid_assertion_kind'],
      ['empty basis', { basis: '' }, 422, 'review_basis_and_assertion_required'],
      ['wrong home', { propertyId: 2 }, 404, 'access_unavailable'],
      ['stale passage', { passage: { ...input.passage, digest: 'b'.repeat(64) } }, 409, 'stale_passage'],
    ]) await call(label, { ...input, ...patch }, status, code);
    await call('create', input, 200);
    assert.deepEqual(await call('retry receipt', input, 200), { accepted: true, concernId: 'staining', revision: 1 });
    const correction = { ...input, expectedRevision: 1, correctionReason: 'Preserve invoice qualification', assertion: 'Invoice records local resealing only.', idempotencyKey: 'correction-1' };
    const corrected = await call('correction', correction, 200); assert.equal(corrected.revision, 2);
    await call('concurrent stale correction', { ...correction, idempotencyKey: 'correction-2' }, 409, 'revision_conflict');
    await call('original retry after correction', input, 409, 'superseded_revision');
    assert.deepEqual(await call('current correction retry receipt', correction, 200), { accepted: true, concernId: 'staining', revision: 2 });
    const readable = await call('read corrected account', null, 200); assert.equal(readable.assertions[0].revision, 2);
    context.source.readable = false;
    await call('retry after source withdrawal', input, 404, 'evidence_unavailable');
    context.source.readable = true;
    withdraw = true; assert.deepEqual(await call('withdraw between reads', null, 200), { assertions: [] });
    withdraw = false;
    await call('dispute correction', { ...correction, expectedRevision: 2, decision: 'disputed', correctionReason: 'Invoice attribution disputed', idempotencyKey: 'dispute-1' }, 200);
    await call('confirmed retry after dispute', correction, 409, 'superseded_revision');
    assert.deepEqual(await call('disputed account', null, 200), { assertions: [] });
  } finally { await new Promise(resolve => server.close(resolve)); }
}
if (require.main === module) exercise().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = exercise;
