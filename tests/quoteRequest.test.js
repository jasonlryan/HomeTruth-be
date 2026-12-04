const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function harness(serviceHistory = false) {
  const state = { relationshipStatus:'active', startDate:null, endDate:null, sourceAccess:'private_document', permission: 'contribute', propertyId: 1, userId: 2, available: true, digest: 'a'.repeat(64), cycle: 'service-event-1', requests: [], dispatches: [], replies: [] };
  function table(rows) {
    const matches = (row, where) => Object.entries(where).every(([key, value]) => row[key] === value);
    return {
      async findOne({ where }) { return rows.find(row => matches(row, where)) || null; },
      async findAll({ where }) { return rows.filter(row => matches(row, where)); },
      async create(values) { const row = { id: rows.length + 1, revision: 1, source_cycle: 'survey', status: 'draft', ...values, async update(v) { Object.assign(this, v); return this; }, toJSON() { return Object.fromEntries(Object.entries(this).filter(([, v]) => typeof v !== 'function')); } }; rows.push(row); return row; },
      async findOrCreate({ where, defaults }) { const found = await this.findOne({ where }); return [found || await this.create({ ...where, ...defaults }), !found]; },
    };
  }
  const models = {
    PropertyPerson: { async findOne({ where }) { return where.property_id === state.propertyId && where.user_id === state.userId ? { relationship_status:state.relationshipStatus, start_date:state.startDate, end_date:state.endDate, permission_level: state.permission } : null; } },
    PropertyTask: { async findOne({ where }) { return where.id === 3 && where.property_id === 1 && where.assigned_user_id === 2 ? { id: 3, source_id: 4, ...(serviceHistory ? { source_type: 'system', source_model: 'HomeItem', task_type: 'service_due', metadata: { eventId: state.cycle } } : {}) } : null; } },
    EvidenceSource: { async findOne() { return { id: 4, source_access:state.sourceAccess, user_document_id: 5, property_document_id: 6, page_number: 2, locator: { start: 0, end: 7, digest: 'a'.repeat(64) } }; } },
    PropertyDocument: { async findOne() { return state.available ? { id: 6 } : null; } },
  };
  // Serialize transactions as MySQL's locked property relationship does.
  let queue = Promise.resolve();
  const db = { transaction(fn) { const next = queue.then(() => fn({ LOCK: { UPDATE: 'UPDATE' } })); queue = next.catch(() => {}); return next; } };
  const original = Module._load;
  const filename = require.resolve('../services/quoteRequestService');
  delete require.cache[filename];
  Module._load = function(name, parent, isMain) {
    if (parent?.filename === filename) {
      if (name === '../config/database') return db;
      if (name === '../models') return models;
      if (name === '../models/quoteRequest') return { QuoteRequest: table(state.requests), QuoteDispatch: table(state.dispatches), ContractorQuotation: table(state.replies) };
      if (name === './serviceQuoteSource') return async () => { if (!state.available) { const e = new Error('Service evidence unavailable'); e.statusCode = 409; throw e; } return { itemId: 4, cycle: state.cycle, snapshot: { sourceKind: 'service_history', itemId: 4, visit: { date: '2026-01-01', description: 'Synthetic service' }, digest: state.digest }, suggestions: draft }; };
      if (name === './surveyPassageService') return { async getPage() { return { text: 'staining on wall', digest: state.digest }; }, selectionMatchesPage(page, selection) { return page.digest === selection.digest; } };
    }
    return original.call(this, name, parent, isMain);
  };
  let service;
  try { service = require(filename); } finally { Module._load = original; }
  return { state, run: (action, body = {}, userId = 2, propertyId = 1, taskId = 3) => service.run(userId, propertyId, taskId, serviceHistory ? { sourceCycle: state.cycle, ...body } : body, action) };
}
const draft = { recipientName: 'Alder Maintenance', recipientEmail: 'contractor@example.invalid', scope: 'Inspect the gutter; quote separately for any additional work.' };
const dispatch = { revision: 1, requestId: '12345678-1234-1234', outcome: 'sent' };

test('persists exact source, recipient and scope for recovery; rejects cross-home and user', async () => {
  const { run } = harness();
  await run('save', draft);
  const read = await run('read');
  assert.equal(read.evidence_snapshot.pageNumber, 2);
  assert.equal(read.evidence_snapshot.excerpt, 'stainin');
  assert.equal(read.recipient_email, draft.recipientEmail);
  assert.equal(read.scope, draft.scope);
  await assert.rejects(run('read', {}, 9), { statusCode: 404 });
  await assert.rejects(run('save', draft, 2, 8), { statusCode: 404 });
  await assert.rejects(run('save', draft, 2, 1, 9), { statusCode: 409 });
});
test('read-only role cannot create or approve', async () => {
  const { state, run } = harness(); state.permission = 'read';
  await assert.rejects(run('save', draft), { statusCode: 403 });
  await assert.rejects(run('approve', { revision: 1 }), { statusCode: 403 });
});
test('revision approval invalidates on recipient or scope edits; stale updates denied', async () => {
  const { run } = harness();
  await run('save', draft);
  await assert.rejects(run('dispatch', dispatch), { statusCode: 409 });
  await run('approve', { revision: 1 });
  const edited = await run('save', { ...draft, recipientEmail: 'other@example.invalid', revision: 1 });
  assert.equal(edited.revision, 2);
  assert.equal(edited.approved_revision, null);
  await assert.rejects(run('dispatch', { ...dispatch, revision: 2 }), { statusCode: 409 });
  await assert.rejects(run('save', { ...draft, revision: 1 }), { statusCode: 409 });
});
test('revoked and changed evidence blocks dispatch but keeps saved draft visible', async () => {
  for (const changed of [false, true]) {
    const { state, run } = harness(); await run('save', draft); await run('approve', { revision: 1 });
    if (changed) state.digest = 'b'.repeat(64); else state.available = false;
    assert.equal((await run('read')).evidenceAvailable, false);
    await assert.rejects(run('dispatch', dispatch), { statusCode: 409 });
    assert.equal(state.dispatches.length, 0);
  }
});
test('concurrent delivery retries create one attempt and immutable synthetic reply', async () => {
  const { run, state } = harness(); await run('save', draft); await run('approve', { revision: 1 });
  await Promise.all([run('dispatch', dispatch), run('dispatch', dispatch)]);
  assert.equal(state.dispatches.length, 1);
  await assert.rejects(run('dispatch', { ...dispatch, requestId: 'different-request-key' }), { statusCode: 409 });
  await assert.rejects(run('save', { ...draft, revision: 1 }), { statusCode: 409 });
  await Promise.all([run('reply', { revision: 1 }), run('reply', { revision: 1 })]);
  assert.equal(state.replies.length, 1);
  const reply = (await run('read')).quotation;
  assert.equal(reply.recipient_email, draft.recipientEmail);
  assert.equal(reply.amount, '360.00'); assert.equal(reply.synthetic, true);
  assert.equal(reply.currency, 'GBP'); assert.equal(reply.valid_until, null);
});
test('failed delivery can retry with a new key; ambiguous delivery blocks resend', async () => {
  const { run, state } = harness(); await run('save', draft); await run('approve', { revision: 1 });
  await run('dispatch', { ...dispatch, outcome: 'failed' });
  await run('dispatch', { ...dispatch, outcome: 'failed' });
  assert.equal(state.dispatches.length, 1);
  await assert.rejects(run('dispatch', dispatch), { statusCode: 409 });
  await run('dispatch', { ...dispatch, requestId: 'different-request-key', outcome: 'ambiguous' });
  await assert.rejects(run('dispatch', { ...dispatch, requestId: 'third-request-key' }), { statusCode: 409 });
  await assert.rejects(run('reply', { revision: 1 }), { statusCode: 409 });
});
test('simulator rejects real contact destinations', async () => {
  const { run } = harness();
  await assert.rejects(run('save', { ...draft, recipientEmail: 'contractor@example.com' }), { statusCode: 400 });
});
test('reconciles only the original ambiguous delivery without creating another; supports checked failure retry', async () => {
  for (const outcome of ['sent', 'failed']) {
    const { run, state } = harness(); await run('save', draft); await run('approve', { revision: 1 });
    await run('dispatch', { ...dispatch, outcome: 'ambiguous' });
    await assert.rejects(run('reconcile', { revision: 1, dispatchId: 99, outcome }), { statusCode: 409 });
    const body = { revision: 1, dispatchId: 1, outcome };
    await Promise.all([run('reconcile', body), run('reconcile', body)]);
    assert.equal(state.dispatches.length, 1);
    assert.equal(state.dispatches[0].outcome, 'ambiguous');
    assert.equal(state.dispatches[0].reconciled_outcome, outcome);
    await assert.rejects(run('reconcile', { ...body, outcome: outcome === 'sent' ? 'failed' : 'sent' }), { statusCode: 409 });
    if (outcome === 'sent') {
      await run('reply', { revision: 1 });
      assert.equal(state.replies[0].dispatch_id, 1);
      await assert.rejects(run('dispatch', { ...dispatch, requestId: 'second-request-key' }), { statusCode: 409 });
    } else {
      await run('dispatch', { ...dispatch, requestId: 'second-request-key' });
      assert.equal(state.dispatches.length, 2);
    }
  }
});
test('revoked or changed evidence redacts the saved excerpt and all dispatch snapshots', async () => {
  for (const changed of [false, true]) {
    const { run, state } = harness(); await run('save', draft); await run('approve', { revision: 1 }); await run('dispatch', dispatch);
    if (changed) state.digest = 'b'.repeat(64); else state.available = false;
    const result = await run('read');
    assert.equal(result.evidenceAvailable, false);
    assert.equal(result.evidence_snapshot, null);
    assert.equal(result.dispatches[0].payload.evidence, undefined);
    assert.equal(JSON.stringify(result).includes('stainin'), false);
    assert.equal(result.dispatches[0].payload.recipientEmail, draft.recipientEmail);
  }
});
test('database JSON key reordering preserves semantic approval binding', async () => {
  const { run, state } = harness(); await run('save', draft);
  state.requests[0].evidence_snapshot = Object.fromEntries(Object.entries(state.requests[0].evidence_snapshot).reverse());
  await run('approve', { revision: 1 });
  await run('dispatch', dispatch);
  assert.equal(state.dispatches.length, 1);
});

test('service reminders share one revisioned draft and all approval, retry and redaction rules', async () => {
  const { run, state } = harness(true);
  const preview = await run('read'); assert.equal(preview.suggestions.recipientEmail, draft.recipientEmail);
  await Promise.all([run('save', draft), run('save', draft)]);
  assert.equal(state.requests.length, 1); assert.equal(state.requests[0].source_kind, 'service_history');
  assert.equal(state.requests[0].source_item_id, 4); assert.equal(state.requests[0].evidence_source_id, null);
  await run('approve', { revision: 1 });
  const edited = await run('save', { ...draft, scope: 'Changed service scope', revision: 1 });
  assert.equal(edited.revision, 2); assert.equal(edited.approved_revision, null);
  await run('approve', { revision: 2 });
  state.digest = 'changed'; await assert.rejects(run('dispatch', { ...dispatch, revision: 2 }), { statusCode: 409 });
  assert.equal((await run('read')).evidence_snapshot, null);
  state.available = false; assert.equal((await run('read')).evidenceAvailable, false);
  assert.equal(state.dispatches.length, 0);
});

test('future service cycles get a distinct draft while retaining original dispatched request', async () => {
  const { run, state } = harness(true); await run('save', draft); await run('approve', { revision: 1 }); await run('dispatch', dispatch);
  state.cycle = 'service-event-2'; assert.equal((await run('read')).request, null);
  const next = await run('save', draft); assert.equal(next.id, 2); assert.equal(next.status, 'draft');
  await run('save', draft); assert.equal(state.requests.length, 2); assert.equal(state.requests[0].status, 'sent'); assert.equal(state.dispatches[0].quote_request_id, 1);
});

test('stale cycle token cannot approve or overwrite the next cycle at the same revision', async () => {
  const { run, state } = harness(true); await run('save', draft); state.cycle = 'service-event-2'; await run('save', draft);
  await assert.rejects(run('approve', { revision: 1, sourceCycle: 'service-event-1' }), { statusCode: 409 });
  await assert.rejects(run('save', { ...draft, scope: 'Old tab', revision: 1, sourceCycle: 'service-event-1' }), { statusCode: 409 });
  assert.equal(state.requests[1].scope, draft.scope); assert.equal(state.requests[1].approved_revision, undefined);
});

test('unavailable new service cycle never restores a prior cycle recipient or dispatch', async () => {
  const { run, state } = harness(true); await run('save', draft); await run('approve', { revision: 1 }); await run('dispatch', dispatch);
  state.cycle = 'service-event-2'; state.available = false; const read = await run('read');
  assert.equal(read.request, null); assert.equal(read.evidenceAvailable, false);
  assert.equal(read.recipient_email, undefined); assert.equal(read.dispatches, undefined); assert.equal(read.evidence_snapshot, null);
});


test('unknown evidence classification blocks dependent quote mutations and source recovery', async () => {
  const {run,state}=harness();
  await run('save',draft);
  state.sourceAccess='unknown';
  const restored=await run('read');
  assert.equal(restored.evidenceAvailable,false);
  assert.equal(restored.evidence_snapshot,null);
  await assert.rejects(run('save',{...draft,revision:1}),{statusCode:409});
  await assert.rejects(run('approve',{revision:1}),{statusCode:409});
  assert.equal(state.dispatches.length,0);
});


test('dated or revoked relationships deny every direct survey and service quote action', async () => {
  for (const serviceHistory of [false, true]) {
    for (const change of [{endDate:'2000-01-01'}, {startDate:'2999-01-01'}, {relationshipStatus:'revoked'}]) {
      const {run,state} = harness(serviceHistory);
      await run('save', draft);
      await run('approve', {revision:1});
      Object.assign(state,change);
      for (const [action,body] of [['read',{}], ['save',{...draft,revision:1}], ['approve',{revision:1}], ['dispatch',dispatch], ['reply',{revision:1}], ['reconcile',{dispatchId:1,outcome:'sent'}]]) {
        await assert.rejects(run(action,body),{statusCode:404},action+' must require a current dated relationship');
      }
      assert.equal(state.dispatches.length,0);
      assert.equal(state.replies.length,0);
      assert.equal(state.requests.length,1);
    }
  }
});

test('current dated relationship preserves authorized quote recovery', async () => {
  for (const serviceHistory of [false,true]) {
    const {run,state}=harness(serviceHistory);
    state.startDate='2000-01-01';state.endDate='2999-01-01';
    await run('save',draft);
    assert.equal((await run('read')).recipient_email,draft.recipientEmail);
  }
});
