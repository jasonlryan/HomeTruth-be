"use strict";
// Mutates only a disposable, explicitly named demo project. Never the shared demo.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { assertDemoTarget } = require('./target');
if (!/^hometruth-investor-demo-[a-z0-9][a-z0-9_-]*$/.test(process.env.COMPOSE_PROJECT_NAME || '') || process.env.KAN9_DISPOSABLE_REHEARSAL !== 'true')
  throw Error('Set KAN9_DISPOSABLE_REHEARSAL=true and a separate demo COMPOSE_PROJECT_NAME');
const requestedProject = process.env.COMPOSE_PROJECT_NAME;
const envFile = process.env.KAN9_DEMO_ENV_FILE;
if (!envFile) throw Error('KAN9_DEMO_ENV_FILE must name the disposable project local.env');
Object.assign(process.env, require('dotenv').parse(fs.readFileSync(envFile)));
if (process.env.COMPOSE_PROJECT_NAME !== requestedProject || process.env.DB_PORT === '3360')
  throw Error('Saved environment must match the explicitly named separate project and non-default DB port');
process.env.DEMO_DB_PORT ||= process.env.DB_PORT;
assertDemoTarget(process.env);
Object.assign(process.env, {
  APP_ENV: 'local', NODE_ENV: 'development', AUTO_SYNC_DB: 'false',
  JWT_SECRET: crypto.randomBytes(48).toString('hex'), PORT: '8499',
  SENDGRID_API_KEY: 'SG.demo-disabled', OPENAI_API_KEY: 'demo-disabled',
  FRONTEND_URL: 'http://localhost:3014', APP_NAME: 'HomeTruth', SERVER_BASE_URL: 'http://127.0.0.1:8499',
  AGENCY_REF: 'demo', CLIENT_ID: 'demo', CLIENT_SECRET: 'demo',
});
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../../config/database');
const Claim = require('../../models/demoPropertyClaim');
const User = require('../../models/User');
const Property = require('../../models/property');
const Person = require('../../models/propertyPerson');
const auth = require('../../Middleware/authMiddleware');
const PropertyRecordController = require('../../Controllers/propertyRecordController');
let server;
async function main() {
  await db.authenticate();
  const maya = await User.findOne({ where: { email: 'maya.demo@example.invalid' } });
  const reviewer = await User.findOne({ where: { email: 'admin.demo@example.invalid' } });
  const ben = await User.findByPk(1);
  const stranger = await User.findByPk(2);
  const property = await Property.findOne({ where: { source_ref: 'brighton-demo:456' } });
  assert(maya && reviewer && ben && stranger && property, 'Controlled fixture prerequisites missing');
  assert.equal(await Claim.count({ where: { property_id: property.id } }), 0, 'Disposable fixture must start without claims; existing rows are never cleared');
  const peopleBefore = await Person.count();
  const createdIds = new Set();
  try {
    const app = express();
    app.use(express.json());
    app.use('/api/demo/property-claims', require('../../routes/demoPropertyClaimRoutes'));
    app.get('/api/property-records/:id', auth, PropertyRecordController.getPropertyRecord);
    app.get('/api/property-records/:id/documents', auth, PropertyRecordController.listPropertyDocuments);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const token = (user, extra = {}) => jwt.sign({ id: user.id, role: user.role, ...extra }, process.env.JWT_SECRET, { expiresIn: '5m' });
    async function request(path, user, method = 'GET', body, expected = 200, customToken) {
      const response = await fetch(origin + path, { method, headers: {
        ...(user ? { authorization: customToken || token(user) } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json();
      assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(result)}`);
      if (path.startsWith('/api/demo/')) assert.equal(response.headers.get('cache-control'), 'no-store');
      return result.data;
    }
    const base = '/api/demo/property-claims';
    const tenantBody = { address_selection_id: 'demo-brighton:456', relationship_type: 'tenant' };
    await request(base, null, 'POST', tenantBody, 401);
    await request(base, maya, 'POST', tenantBody, 401, jwt.sign({ id: maya.id }, 'wrong-key'));
    await request(base, maya, 'POST', { ...tenantBody, applicant_id: ben.id }, 400);
    const [first, repeated] = await Promise.all([request(base, maya, 'POST', tenantBody, 201), request(base, maya, 'POST', tenantBody, 201)]);
    createdIds.add(first.id);
    createdIds.add(repeated.id);
    assert.equal(first.id, repeated.id, 'Concurrent submission must reuse one claim');
    assert.equal(first.evidence_status, 'submitted', 'Existing authorised Maya evidence needs no extra applicant step');
    const competing = await request(base, ben, 'POST', { ...tenantBody, relationship_type: 'owner' }, 201);
    createdIds.add(competing.id);
    assert.equal(competing.evidence_status, 'missing');
    await request(`${base}/${first.id}/access`, maya, 'GET', undefined, 403);
    await request(`${base}/${first.id}`, ben, 'GET', undefined, 404);
    await request(`${base}/${competing.id}`, maya, 'GET', undefined, 404);
    await request(`${base}/${first.id}/review`, maya, 'POST', { decision: 'approved', reason: 'Controlled proof review' }, 403);
    await request(`${base}/review-queue`, stranger, 'GET', undefined, 403, token(stranger, { role: 'admin' }));
    await request(`${base}/${first.id}/evidence`, maya, 'POST', { source_ref: 'forged', verified: true }, 400);
    await request(`${base}/${competing.id}/review`, reviewer, 'POST', { decision: 'approved', reason: 'Controlled proof review' }, 422);
    await request(`${base}/${first.id}/review`, reviewer, 'POST', { decision: 'needs_more_evidence', reason: '' }, 400);
    const more = { decision: 'needs_more_evidence', reason: 'Independent fixture review requested' };
    const requested = await request(`${base}/${first.id}/review`, reviewer, 'POST', more);
    const requestedAgain = await request(`${base}/${first.id}/review`, reviewer, 'POST', more);
    assert.equal(requested.status, 'needs_more_evidence');
    assert.equal(requestedAgain.review_history.length, 1, 'Identical review retry must not append an audit entry');
    const refreshed = await request(`${base}/${first.id}/evidence`, maya, 'POST', {});
    assert.equal(refreshed.status, 'needs_more_evidence', 'Identical existing evidence must preserve reviewer request');
    assert.equal(refreshed.review_history.length, 1, 'Evidence refresh must preserve decision history');
    const queue = await request(`${base}/review-queue`, reviewer);
    assert.equal(queue.claims.length, 2);
    const [approved, approvedAgain] = await Promise.all([
      request(`${base}/${first.id}/review`, reviewer, 'POST', { decision: 'approved', reason: 'Checked controlled tenancy proof' }),
      request(`${base}/${first.id}/review`, reviewer, 'POST', { decision: 'approved', reason: 'Checked controlled tenancy proof' }),
    ]);
    assert.equal(approved.status, 'approved');
    assert.equal(approvedAgain.review_history.length, 2);
    await request(`${base}/${first.id}/review`, reviewer, 'POST', { decision: 'approved', reason: 'Changed final reason' }, 409);
    assert.equal((await request(`${base}/${competing.id}`, ben)).status, 'pending');
    const summary = await request(`${base}/${first.id}/access`, maya);
    assert.deepEqual(Object.keys(summary).sort(), ['address', 'claim_id', 'postcode', 'relationship_type', 'scope', 'synthetic', 'property', 'tenancy'].sort());
    assert.equal(summary.scope, 'synthetic_claim_receipt');
    assert.deepEqual(Object.keys(summary.property).sort(), ['dataset', 'property_type', 'source_ref']);
    assert.deepEqual(Object.keys(summary.tenancy).sort(), ['reference', 'valid_from', 'valid_to']);
    await request(`${base}/${first.id}/access`, stranger, 'GET', undefined, 404);
    await request(`/api/property-records/${property.id}`, maya, 'GET', undefined, 404);
    await request(`/api/property-records/${property.id}/documents`, maya, 'GET', undefined, 404);
    assert.equal(await Person.count(), peopleBefore, 'No household/admin relationships may be created');
    assert.equal(await Claim.count({ where: { property_id: property.id } }), 2);
    const finalHistory = (await Claim.findByPk(first.id)).review_history;
    assert.equal(finalHistory.length, 2, 'Reviewer request and one final decision retained');
    assert.equal(finalHistory.filter(entry => entry.decision === 'approved').length, 1, 'Exactly one audited grant decision');
    await Claim.update({ evidence_expires_at: new Date(Date.now() - 1000) }, { where: { id: first.id } });
    await request(`${base}/${first.id}/access`, maya, 'GET', undefined, 403);
    const expired = await request(`${base}/${first.id}`, maya);
    assert.equal(expired.evidence_status, 'expired');
    assert.match(expired.missing_evidence, /Current verified tenant proof/);
    await request(`${base}/${first.id}/review`, reviewer, 'POST', { decision: 'approved', reason: 'Checked controlled tenancy proof' }, 409);
    console.log('Verified real JWT/Express/MySQL claims: concurrent idempotency, automatic trusted evidence, competing private owner claim, reviewer-only approval, narrow access, expiry, no document or household grants.');
  } finally {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    for (const id of createdIds) await Claim.destroy({ where: { id, property_id: property.id } });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => db.close());
