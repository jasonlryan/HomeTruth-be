const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
function harness() {
  const state = { item: { id: 4, record: { name: 'Boiler', identity: { model: 'B100' }, history: [{ eventId: 'event-1', visitId: 'visit-1', status: 'completed', type: 'service', date: '2026-01-01', nextDate: '2027-01-01', nextDateSource: 'Invoice', description: 'Serviced', sourceKind: 'document', source: 'Service receipt', evidenceId: 5, provider: 'Alder', providerContact: { name: 'Alder contact', email: 'alder@example.invalid', source: 'Owner checked receipt', confirmed: true, confirmedBy: 2, confirmedAt: '2026-01-01T00:00:00Z' } }] } }, document: { id: 6, name: 'Receipt', status: 'ready', text_content: 'Synthetic service receipt' }, link: true };
  const filename = require.resolve('../services/serviceQuoteSource'), original = Module._load;
  delete require.cache[filename];
  Module._load = function(name, parent, main) {
    if (parent?.filename === filename) {
      if (name === '../models/homeItem') return { async findOne({ where }) { return where.property_id === 1 && where.id === 4 ? state.item : null; } };
      if (name === '../models/homeItemEvidence') return { async findOne({ where }) { return state.link && where.item_id === 4 && where.id === 5 ? { id: 5, user_document_id: 6 } : null; } };
      if (name === '../models') return { UserDocument: { async findOne({ where }) { return where.user_id === 2 ? state.document : null; } } };
    }
    return original.call(this, name, parent, main);
  };
  let source; try { source = require(filename); } finally { Module._load = original; }
  class QuoteError extends Error { constructor(message, statusCode) { super(message); this.statusCode = statusCode; } }
  const task = { status: 'open', source_id: 4, due_date: '2027-01-01', metadata: { visitId: 'visit-1', eventId: 'event-1' } };
  return { state, task, run: (user = 2, home = 1) => source(user, home, task, { LOCK: { UPDATE: 'UPDATE' } }, QuoteError) };
}
test('exact reminder resolves visit evidence and explicitly owner-confirmed contact', async () => {
  const { run, state } = harness(); const result = await run(); assert.equal(result.suggestions.recipientEmail, 'alder@example.invalid'); assert.equal(result.snapshot.evidence.documentId, 6); assert.equal(result.cycle, 'event-1');
  state.item.version = 9; state.item.record.identity.serial = 'private serial edit'; assert.deepEqual((await run()).snapshot, result.snapshot);
  delete state.item.record.history[0].providerContact; const missing = await run(); assert.equal(missing.suggestions.recipientEmail, ''); assert.equal(missing.contactAvailable, false);
});
test('cross-home item, private document, missing evidence and conflicting visit block source', async () => {
  for (const change of [h => h.state.item = null, h => h.state.link = false, h => h.state.document = null, h => h.task.metadata.eventId = 'other', h => h.task.due_date = '2028-01-01']) { const h = harness(); change(h); await assert.rejects(h.run(), { statusCode: 409 }); }
  const h = harness(); await assert.rejects(h.run(9), { statusCode: 409 }); await assert.rejects(h.run(2, 9), { statusCode: 409 });
});
test('changed document content changes exact evidence snapshot; declared source works only explicitly', async () => {
  const h = harness(), old = await h.run(); h.state.document.text_content += ' changed'; assert.notEqual((await h.run()).snapshot.evidence.digest, old.snapshot.evidence.digest);
  delete h.state.item.record.history[0].evidenceId; await assert.rejects(h.run(), { statusCode: 409 }); h.state.item.record.history[0].sourceKind = 'owner_declaration'; assert.equal((await h.run()).snapshot.evidence, null);
});
