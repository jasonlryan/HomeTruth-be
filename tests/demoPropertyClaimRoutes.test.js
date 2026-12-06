"use strict";
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const { assertDemoTarget } = require('../scripts/investor-demo/target');
const claimId = '11111111-1111-4111-8111-111111111111';
const demo = { DB_HOST: '127.0.0.1', DB_NAME: 'hometruth_investor_demo', DB_USER: 'investor_demo', DB_PORT: '3360', DB_PASSWORD: 'synthetic' };
async function harness(t, environment = demo) {
  const calls = [];
  let failure;
  const service = Object.fromEntries(['create', 'status', 'reviewQueue', 'addEvidence', 'review', 'access'].map(method => [method, async (...args) => {
    calls.push({ method, args });
    if (failure) throw failure;
    return { claim_id: claimId, status: 'pending' };
  }]));
  const sandbox = { module: { exports: {} }, process: { env: environment }, console: { error() {} }, require(name) {
    if (name === 'express') return express;
    if (name === '../scripts/investor-demo/target') return { assertDemoTarget };
    if (name === '../services/demoPropertyClaimService') return service;
    if (name === '../Middleware/authMiddleware') return (req, res, next) => {
      if (!req.headers.authorization) return res.status(401).json({ message: 'Authentication required' });
      req.user = { id: req.headers.authorization === 'invalid-id' ? undefined : 42 };
      next();
    };
    throw Error('Unexpected dependency ' + name);
  }};
  vm.runInNewContext(fs.readFileSync(require.resolve('../routes/demoPropertyClaimRoutes'), 'utf8'), sandbox);
  const app = express();
  app.use(express.json());
  app.use('/api/demo/property-claims', sandbox.module.exports);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { calls, fail: error => { failure = error; }, async request(path = '', method = 'GET', body, token = 'applicant') {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/demo/property-claims${path}`, {
      method, headers: { ...(token ? { authorization: token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, cache: response.headers.get('cache-control'), body: text.startsWith('{') ? JSON.parse(text) : text };
  }};
}
test('claim HTTP surface is hidden off-demo and authenticates before calling services', async t => {
  for (const environment of [{}, { ...demo, NODE_ENV: 'production' }, { ...demo, DB_HOST: 'remote' }]) {
    const h = await harness(t, environment);
    assert.equal((await h.request('', 'POST', {}, null)).status, 404);
    assert.equal(h.calls.length, 0);
  }
  const h = await harness(t);
  for (const token of [null, 'invalid-id']) {
    const response = await h.request('', 'POST', {}, token);
    assert.equal(response.status, 401);
    assert.equal(response.cache, 'no-store');
  }
  assert.equal(h.calls.length, 0);
});
test('HTTP actions bind authenticated actor and reject client authority or evidence metadata', async t => {
  const h = await harness(t);
  const create = { address_selection_id: 'demo-brighton:456', relationship_type: 'tenant' };
  assert.equal((await h.request('', 'POST', create)).status, 201);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.pop())), { method: 'create', args: [42, create] });
  for (const [path, method, body, service] of [
    ['/review-queue', 'GET', undefined, 'reviewQueue'],
    [`/${claimId}`, 'GET', undefined, 'status'],
    [`/${claimId}/evidence`, 'POST', {}, 'addEvidence'],
    [`/${claimId}/review`, 'POST', { decision: 'approved', reason: 'Checked tenancy' }, 'review'],
    [`/${claimId}/access`, 'GET', undefined, 'access'],
  ]) {
    const result = await h.request(path, method, body);
    assert.equal(result.status, 200);
    assert.equal(result.cache, 'no-store');
    const call = h.calls.pop();
    assert.equal(call.method, service);
    assert.equal(call.args[0], 42);
    if (service !== 'reviewQueue') assert.equal(call.args[1], claimId);
  }
  for (const [path, body] of [['', { ...create, applicant_id: 99 }], [`/${claimId}/evidence`, { source_ref: 'forged' }], [`/${claimId}/review`, { decision: 'approved', reviewer_id: 99 }], ['', []]]) {
    assert.equal((await h.request(path, 'POST', body)).status, 400);
  }
  assert.equal((await h.request('/not-a-uuid')).status, 400);
  assert.equal(h.calls.length, 0);
});
test('HTTP service denials preserve status and internal failures do not expose database details', async t => {
  const h = await harness(t);
  for (const status of [400, 401, 403, 404, 409, 422]) {
    h.fail(Object.assign(new Error('Claim unavailable'), { statusCode: status }));
    assert.equal((await h.request(`/${claimId}`)).status, status);
  }
  h.fail(new Error('SELECT private_document FROM mysql://secret'));
  const response = await h.request(`/${claimId}`);
  assert.equal(response.status, 500);
  assert.deepEqual(response.body, { success: false, message: 'Property claim unavailable' });
});
