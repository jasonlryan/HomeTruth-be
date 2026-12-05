'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateAssociation, replayReceipt, readAssociations } = require('../services/concernAssociationContract');
function fixture() {
  const passage = { sourceId: 4, version: 'v1', digest: 'a'.repeat(64), page: 2, start: 0, end: 20 };
  const input = { propertyId: 1, concernId: 'staining', passage, kind: 'recorded_work', assertion: 'Contractor recorded resealing.', basis: 'Invoice explicitly identifies this finding.', decision: 'confirmed', eventDate: '2026-02-11', author: { status: 'unknown' }, expectedRevision: 0, idempotencyKey: 'request-1' };
  const context = { principalId: 7, now: new Date('2026-12-05T12:00:00Z'), relationship: { user_id: 7, property_id: 1, permission_level: 'contribute', relationship_status: 'active' }, concern: { id: 'staining', propertyId: 1 }, source: { id: 4, version: 'v1', digest: passage.digest, page: 2, start: 0, end: 20, text: 'Resealed gutter joint', readable: true, propertyId: 1, sourceDate: '2026-02-12' } };
  return { input, context };
}
test('server derives reviewer and time, keeps event date separate, strips claimed authorship', () => {
  const { input, context } = fixture();
  const result = validateAssociation({ ...input, reviewedBy: 999, author: { status: 'unknown', name: 'Uploader' } }, context);
  assert.equal(result.reviewedBy, 7); assert.equal(result.reviewedAt, context.now.toISOString());
  assert.equal(result.eventDate, '2026-02-11'); assert.equal(result.sourceDate, '2026-02-12'); assert.deepEqual(result.author, { status: 'unknown' });
});
for (const [name, mutate, code] of [
  ['unknown kind', i => { i.kind = 'resolved'; }, 'invalid_assertion_kind'],
  ['empty basis', i => { i.basis = ' '; }, 'review_basis_and_assertion_required'],
  ['stale digest', i => { i.passage.digest = 'b'.repeat(64); }, 'stale_passage'],
  ['wrong home', i => { i.propertyId = 2; }, 'access_unavailable'],
  ['missing inspection scope', i => { i.kind = 'inspection_observation'; }, 'inspection_scope_and_limits_required'],
  ['invalid calendar date', i => { i.eventDate = '2026-02-30'; }, 'invalid_date'],
]) test(name, () => { const { input, context } = fixture(); mutate(input); assert.throws(() => validateAssociation(input, context), e => e.code === code); });
test('correction preserves concern, records prior and rejects concurrent stale revision', () => {
  const { input, context } = fixture(); const prior = validateAssociation(input, context);
  const correction = { ...input, expectedRevision: 1, correctionReason: 'Invoice date corrected', eventDate: null, idempotencyKey: 'request-2' };
  const next = validateAssociation(correction, { ...context, prior });
  assert.equal(next.concernId, prior.concernId); assert.equal(next.revision, 2); assert.equal(next.supersedesRevision, 1);
  assert.throws(() => validateAssociation(correction, { ...context, prior: next }), e => e.code === 'revision_conflict');
});
test('second read suppresses withdrawn source, disputed and corrected-away citation', async () => {
  for (const change of [c => { c.source.readable = false; }, c => { c.association.decision = 'disputed'; }, c => { c.source.digest = 'b'.repeat(64); }, c => { c.relationship.end_date = '2026-12-05'; }]) {
    const { input, context } = fixture(); context.association = validateAssociation(input, context); let reads = 0;
    const result = await readAssociations({ principalId: 7, concernId: 'staining', propertyId: 1, associationIds: [1], resolve: async () => { reads++; const c = structuredClone(context); if (reads === 2) change(c); return c; } });
    assert.equal(reads, 2); assert.deepEqual(result, { assertions: [] });
  }
});
test('reader uses current correction and allows current read-only permission', async () => {
  const { input, context } = fixture(); const prior = validateAssociation(input, context); let reads = 0;
  const corrected = validateAssociation({ ...input, expectedRevision: 1, correctionReason: 'Qualified wording', assertion: 'Recorded local resealing only.' }, { ...context, prior });
  const result = await readAssociations({ principalId: 7, concernId: 'staining', propertyId: 1, associationIds: [1], resolve: async () => ({ ...context, relationship: { ...context.relationship, permission_level: 'read' }, association: ++reads === 1 ? prior : corrected }) });
  assert.equal(result.assertions[0].revision, 2); assert.equal(result.assertions[0].assertion, corrected.assertion);
});
test('reader fails closed for absent context, other concern, principal or malformed source', async () => {
  for (const change of [() => null, c => ({ ...c, concern: { id: 'other', propertyId: 1 } }), c => ({ ...c, principalId: 8 }), c => ({ ...c, source: { ...c.source, digest: undefined } })]) {
    const { input, context } = fixture(); context.association = validateAssociation(input, context);
    assert.deepEqual(await readAssociations({ principalId: 7, concernId: 'staining', propertyId: 1, associationIds: [1], resolve: async () => change(context) }), { assertions: [] });
  }
});

test('null write is typed error and read rejects corrupt stored provenance or property', async () => {
  assert.throws(() => validateAssociation(null, {}), e => e.code === 'invalid_input');
  for (const patch of [{ propertyId: 2 }, { concernId: '' }, { revision: null }, { reviewedBy: null }, { reviewedAt: null }]) {
    const { input, context } = fixture(); context.association = { ...validateAssociation(input, context), ...patch };
    assert.deepEqual(await readAssociations({ principalId: 7, propertyId: 1, concernId: 'staining', associationIds: [1], resolve: async () => context }), { assertions: [] });
  }
});

test('replay yields only a receipt and rejects corrected or disputed history', () => {
  const { input, context } = fixture(); const created = validateAssociation(input, context);
  assert.deepEqual(replayReceipt(input, { ...context, prior: created }, created), { accepted: true, concernId: 'staining', revision: 1 });
  for (const decision of ['confirmed', 'disputed']) {
    const corrected = validateAssociation({ ...input, expectedRevision: 1, correctionReason: 'Reviewed correction', decision, idempotencyKey: 'new-key' }, { ...context, prior: created });
    assert.throws(() => replayReceipt(input, { ...context, prior: corrected }, created), e => e.code === 'superseded_revision');
  }
  assert.throws(() => replayReceipt(input, { ...context, prior: created, source: { ...context.source, readable: false } }, created), e => e.code === 'evidence_unavailable');
});
test('phase one rejects multi-source reads without a batch final permission snapshot', async () => {
  await assert.rejects(readAssociations({ associationIds: [1, 2], resolve: () => assert.fail('must not resolve') }), e => e.code === 'single_association_only');
});
