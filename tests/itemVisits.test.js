const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const createVisits = require('../services/itemVisits');
function harness() {
  const rows = [1, 2].map(id => ({ id, property_id: 1, version: 1, archived: false, record: { name: `Boiler ${id}`, category: 'system', identity: { method: 'manual' }, history: [{ date: '2020-01-01', type: 'installation', description: 'Original installation' }] }, async update(v) { Object.assign(this, v); } }));
  const tasks = [], events = [];
  let allowed = true, queue = Promise.resolve();
  const Item = { async findOne({ where }) { return rows.find(row => Object.entries(where).every(([k, v]) => row[k] === v)); } };
  const items = { async permission(user, home) { if (!allowed || user !== 2 || home !== 1) throw Object.assign(new Error('Denied'), { statusCode: 403 }); }, async find(user, home, itemId) { await this.permission(user, home); const row = await Item.findOne({ where: { id: itemId, property_id: home } }); if (!row) throw Object.assign(new Error('Missing'), { statusCode: 404 }); return row; }, async document(user, documentId) { if (documentId !== 5) throw new Error('Private document denied'); } };
  const Task = { async findOne({ where }) { return tasks.find(row => Object.entries(where).every(([k, v]) => row[k] === v)); }, async create(values) { const row = { id: tasks.length + 1, ...values, async update(v) { Object.assign(this, v); } }; tasks.push(row); return row; } };
  const service = createVisits({ items, Item, Evidence: { async findOne({ where }) { return where.id === 4 && where.item_id === 1 ? { match_status: 'user_confirmed', user_document_id: 5 } : null; } }, Task, now: () => new Date("2030-01-01T12:00:00Z"), TaskEvent: { async create(v) { events.push(v); } }, db: { transaction(fn) { const next = queue.then(() => fn({ LOCK: { UPDATE: 'UPDATE' } })); queue = next.catch(() => {}); return next; } } });
  return { rows, tasks, events, deny() { allowed = false; }, append: (event, itemId = 1, version = rows[itemId - 1]?.version, user = 2, home = 1) => service.append(user, home, itemId, { version, event }) };
}
const visit = (extra = {}) => ({ eventId: randomUUID(), visitId: randomUUID(), status: 'completed', type: 'service', date: '2026-01-01', description: 'Boiler serviced', provider: 'Alder', sourceKind: 'owner_declaration', source: 'Owner confirms completed service and next due date', outcome: 'Serviced successfully', nextDate: '2027-01-01', nextDateSource: 'Explicit owner entry after service', ...extra });
test('two visits retain installation and first visit; retries do not duplicate item reminder', async () => {
  const h = harness(), first = visit();
  await h.append(first); await h.append(first, 1, 1);
  assert.equal(h.rows[0].record.history.length, 2); assert.equal(h.tasks.length, 1);
  const second = visit({ date: '2027-01-01', nextDate: '2028-01-01' }); await h.append(second);
  assert.equal(h.rows[0].record.history.length, 3); assert.equal(h.tasks.length, 1); assert.equal(h.tasks[0].due_date, '2028-01-01');
  await h.append(visit(), 2); assert.equal(h.tasks.length, 2); assert.equal(h.tasks[1].source_id, 2);
});
test('unknown date proposals and cancellations preserve history without inventing reminder or completion', async () => {
  const h = harness(), proposal = visit({ status: 'proposed', date: '', nextDate: '', outcome: '', sourceKind: 'quote' }); await h.append(proposal);
  assert.equal(h.tasks.length, 0);
  const cancelled = { ...proposal, eventId: randomUUID(), previousEventId: proposal.eventId, status: 'cancelled' }; await h.append(cancelled);
  assert.equal(h.rows[0].record.history.length, 3); assert.equal(h.tasks.length, 0);
  await assert.rejects(h.append({ ...cancelled, eventId: randomUUID(), previousEventId: cancelled.eventId, status: 'completed', date: '2026-01-01', outcome: 'Work done' }), /closed/);
});
test('quote alone cannot complete; confirmation and actual outcome required; evidence scoped to item', async () => {
  const h = harness();
  await assert.rejects(h.append(visit({ sourceKind: 'quote' })), /quote/);
  await assert.rejects(h.append(visit({ status: 'confirmed', nextDate: '' })), /confirmation/);
  await assert.rejects(h.append(visit({ date: '', nextDate: '' })), /actual date/);
  await assert.rejects(h.append(visit({ sourceKind: 'document', evidenceId: 4 }), 2), /evidence/);
  await h.append(visit({ sourceKind: 'document', evidenceId: 4 }));
});
test('stale writes, conflicting retries, cross-home/user and read-only access denied', async () => {
  const h = harness(), first = visit(); await h.append(first);
  await assert.rejects(h.append(visit(), 1, 1), { statusCode: 409 });
  await assert.rejects(h.append({ ...first, provider: 'Different' }), { statusCode: 409 });
  await assert.rejects(h.append(visit(), 1, 2, 9), { statusCode: 403 });
  await assert.rejects(h.append(visit(), 1, 2, 2, 8), { statusCode: 403 });
  h.deny(); await assert.rejects(h.append(visit()), { statusCode: 403 });
});
test('confirmed to completed keeps both states; next-date unknown closes due reminder; old visit cannot regress reminder', async () => {
  const h = harness(); await h.append(visit());
  const proposed = visit({ status: 'confirmed', date: '', nextDate: '', scheduledDate: '2027-01-01', confirmation: 'Owner records written appointment confirmation' }); await h.append(proposed);
  await h.append({ ...proposed, eventId: randomUUID(), previousEventId: proposed.eventId, status: 'completed', date: '2027-01-01', outcome: 'Service complete' });
  assert.equal(h.tasks[0].status, 'completed');
  await h.append(visit({ date: '2025-01-01', nextDate: '2026-01-01' })); assert.equal(h.tasks[0].status, 'completed');
});
test('concurrent same version has one winner; shared retry key recovers winner', async () => {
 const h = harness(), first = visit(); const results = await Promise.allSettled([h.append(first, 1, 1), h.append(visit(), 1, 1)]); assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); await h.append(first, 1, 1); assert.equal(h.tasks.length, 1);
});

test('due-date basis is distinct from work source and confirmed booking cannot regress', async () => { const h = harness(); await assert.rejects(h.append(visit({ nextDateSource: '' })), /who supplied/); const booking = visit({ status: 'confirmed', scheduledDate: '2026-01-01', confirmation: 'Confirmed by provider', nextDate: '' }); await h.append(booking); await assert.rejects(h.append({ ...booking, previousEventId: booking.eventId, eventId: randomUUID(), status: 'proposed' }), /cannot become/); });

test('unrelated repair preserves annual service reminder and does not block backfilled service', async () => { const h = harness(); await h.append(visit()); await h.append(visit({ type: 'repair', date: '2026-06-01', nextDate: '' })); assert.equal(h.tasks[0].status, 'open'); assert.equal(h.tasks[0].due_date, '2027-01-01'); const backfilled = visit({ date: '2026-03-01', nextDate: '2027-03-01' }); await h.append(backfilled); assert.equal(h.tasks[0].due_date, '2027-03-01'); assert.equal(h.tasks[0].metadata.eventId, backfilled.eventId); });


test('future actual work cannot complete a visit or retire its current reminder', async () => {
 const h = harness(); await h.append(visit());
 const count = h.rows[0].record.history.length;
 await assert.rejects(h.append(visit({ date: '2030-01-02', nextDate: '' })), /future actual date/);
 assert.equal(h.rows[0].record.history.length, count);
 assert.equal(h.tasks[0].status, 'open');
 await h.append(visit({ date: '2030-01-01', nextDate: '' }));
 assert.equal(h.tasks[0].status, 'completed');
});
test('contact confirmation is explicit, attributed by server and immutable across retry', async () => {
  const h = harness(); const event = visit({ providerContact: { name: 'Alder contact', email: 'alder@example.invalid', source: 'Owner checked the synthetic service invoice contact', confirmed: true } });
  await h.append(event); const stored = h.rows[0].record.history.at(-1).providerContact;
  assert.equal(stored.confirmedBy, 2); assert.equal(stored.confirmedAt, '2030-01-01T12:00:00.000Z');
  await h.append(event, 1, 1); assert.deepEqual(h.rows[0].record.history.at(-1).providerContact, stored);
  await assert.rejects(h.append(visit({ providerContact: { ...event.providerContact, confirmedBy: 99 } })), /audit/);
  await assert.rejects(h.append(visit({ providerContact: { ...event.providerContact, email: 'real@example.com' } })));
});

test('contact confirmation cannot be inserted through warranty storage', () => {
  const { record, validate } = require('../services/itemContract');
  assert.throws(() => validate(record, { name: 'Boiler', category: 'system', identity: { method: 'manual' }, warranty: { providerContact: { name: 'Forged', email: 'fake@example.invalid', source: 'Untrusted', confirmed: true, confirmedBy: 2 } } }), /not allowed/);
});
