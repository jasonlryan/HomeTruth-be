// Durable disclosure policy. Missing/legacy classification is never a grant.
// `sourceReadable` must come from a current, authorised evidence-chain check.
module.exports = function propertyFactVisibility(fact, sourceReadable) {
  if (!fact || !['property_shared', 'source_required'].includes(fact.source_access)) return false;
  if (fact.evidence_source_id) return Boolean(sourceReadable);
  return fact.source_access === 'property_shared' && ['manual', 'system'].includes(fact.created_from);
};
