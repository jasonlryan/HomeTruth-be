'use strict';
// Phase-one contract only. No routes or storage are registered by this module.
const currentRead = require('./propertyReadPermission');
class ContractError extends Error {
  constructor(code, statusCode = 422) { super(code); this.code = code; this.statusCode = statusCode; }
}
const fail = (code, status) => { throw new ContractError(code, status); };
const nonblank = value => typeof value === 'string' && value.trim().length > 0;
const date = value => value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
function checkAccess(context, propertyId, write = false) {
  if (!context || !Number.isSafeInteger(propertyId) || propertyId <= 0) fail('access_unavailable', 404);
  const { principalId, relationship, concern, source } = context;
  if (!Number.isSafeInteger(principalId) || principalId <= 0 || !currentRead(relationship, context.now || new Date()) || relationship.user_id !== principalId || relationship.property_id !== propertyId ||
      (write && !['contribute', 'manage', 'admin'].includes(relationship.permission_level))) fail('access_unavailable', 404);
  if (!concern || concern.propertyId !== propertyId || concern.archived || !source || source.readable !== true || source.propertyId !== propertyId) fail('evidence_unavailable', 404);
}
function validateContent(input, context) {
  if (!nonblank(input.concernId) || input.propertyId !== context.concern.propertyId || !Number.isSafeInteger(input.propertyId) || input.propertyId <= 0 || input.concernId !== context.concern.id) fail('concern_mismatch', 404);
  if (!['observation', 'recorded_work', 'inspection_observation'].includes(input.kind)) fail('invalid_assertion_kind');
  if (!nonblank(input.basis) || !nonblank(input.assertion)) fail('review_basis_and_assertion_required');
  if (!['confirmed', 'disputed'].includes(input.decision)) fail('explicit_review_required');
  if (!date(input.eventDate) || !date(context.source.sourceDate)) fail('invalid_date');
  const passage = input.passage;
  const source = context.source;
  if (!Number.isSafeInteger(source.id) || source.id <= 0 || !nonblank(source.version) || !/^[a-f0-9]{64}$/.test(source.digest) || !Number.isSafeInteger(source.page) || source.page < 1 || !Number.isSafeInteger(source.start) || source.start < 0 || !Number.isSafeInteger(source.end) || source.end <= source.start) fail('invalid_source');
  if (!passage || passage.sourceId !== source.id || passage.version !== source.version || passage.digest !== source.digest || passage.page !== source.page || passage.start !== source.start || passage.end !== source.end || !nonblank(source.text)) fail('stale_passage', 409);
  if (input.kind === 'inspection_observation' && (!nonblank(input.testedScope) || !nonblank(input.limits))) fail('inspection_scope_and_limits_required');
  const author = input.author;
  if (!author || !['unknown', 'passage_attributed', 'independently_attested'].includes(author.status) ||
      (author.status !== 'unknown' && !nonblank(author.name)) ||
      (author.status === 'independently_attested' && !nonblank(author.reference))) fail('invalid_author');
  return {
    propertyId: input.propertyId, concernId: input.concernId, kind: input.kind,
    assertion: input.assertion.trim(), basis: input.basis.trim(), decision: input.decision,
    eventDate: input.eventDate, sourceDate: source.sourceDate,
    passage: { sourceId: source.id, version: source.version, digest: source.digest, page: source.page, start: source.start, end: source.end },
    author: { status: author.status, ...(author.status !== 'unknown' ? { name: author.name.trim() } : {}), ...(author.status === 'independently_attested' ? { reference: author.reference.trim() } : {}) },
    ...(input.kind === 'inspection_observation' ? { testedScope: input.testedScope.trim(), limits: input.limits.trim() } : {}),

  };
}
function validateAssociation(input, context) {
  if (!input || typeof input !== 'object') fail('invalid_input');
  checkAccess(context, input.propertyId, true);
  const content = validateContent(input, context);
  if (!nonblank(input.idempotencyKey) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('write_precondition_required');
  const prior = context.prior;
  if (input.expectedRevision !== (prior?.revision || 0)) fail('revision_conflict', 409);
  if (prior && (prior.concernId !== input.concernId || prior.propertyId !== input.propertyId || !nonblank(input.correctionReason))) fail('correction_reason_required');
  return { ...content,
    revision: input.expectedRevision + 1, supersedesRevision: prior?.revision || null,
    correctionReason: prior ? input.correctionReason.trim() : null,
    reviewedBy: context.principalId, reviewedAt: (context.now || new Date()).toISOString(),
    idempotencyKey: input.idempotencyKey,
  };
}
// Idempotency replay never releases cached documentary assertions. Reauthorise
// against current evidence, then require the receipt to identify the current row.
function replayReceipt(input, context, receipt) {
  if (!input || typeof input !== 'object') fail('invalid_input');
  checkAccess(context, input.propertyId, true);
  validateContent(input, context);
  const current = context.prior;
  if (!receipt || !current || current.propertyId !== input.propertyId || current.concernId !== input.concernId ||
      current.revision !== receipt.revision || current.idempotencyKey !== input.idempotencyKey ||
      current.decision !== input.decision) fail('superseded_revision', 409);
  return { accepted: true, concernId: current.concernId, revision: current.revision };
}
// resolve must freshly load principal/home/source access and current association on
// every call. No context from the first pass is accepted as final authority.
async function readAssociations({ principalId, propertyId, concernId, associationIds, resolve }) {
  // Phase one intentionally supports one association only. Production needs a
  // batch final access/revision snapshot before accepting multiple sources.
  if (!Array.isArray(associationIds) || associationIds.length > 1) fail('single_association_only');
  const bound = context => {
    checkAccess(context, propertyId);
    if (context.principalId !== principalId || context.concern.id !== concernId) fail('access_unavailable', 404);
  };
  const candidates = [];
  for (const id of associationIds) {
    const first = await resolve(id);
    try { bound(first); } catch (error) { if (error instanceof ContractError) continue; throw error; }
    candidates.push(id);
  }
  const assertions = [];
  for (const id of candidates) {
    const final = await resolve(id);
    try {
      bound(final);
      const association = final.association;
      if (!association || association.decision !== 'confirmed' || !Number.isSafeInteger(association.revision) || association.revision < 1 || !Number.isSafeInteger(association.reviewedBy) || association.reviewedBy <= 0 || !nonblank(association.reviewedAt) || Number.isNaN(Date.parse(association.reviewedAt))) continue;
      const checked = validateContent(association, final);
      // Keep the stored review metadata; checking content is not a new review.
      assertions.push({ kind: checked.kind, assertion: checked.assertion, eventDate: checked.eventDate, sourceDate: checked.sourceDate, passage: checked.passage, author: checked.author, revision: association.revision, ...(checked.kind === 'inspection_observation' ? { testedScope: checked.testedScope, limits: checked.limits } : {}) });
    } catch (error) { if (!(error instanceof ContractError)) throw error; }
  }
  return { assertions };
}
module.exports = { ContractError, validateAssociation, replayReceipt, readAssociations, validateContent, checkAccess };
