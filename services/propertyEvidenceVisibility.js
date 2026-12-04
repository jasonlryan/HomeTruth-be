// A surviving source row is not proof that its original private upload survived.
module.exports = function propertyEvidenceVisibility(source, documentReadable) {
  if (!source || !['private_document', 'property_reference'].includes(source.source_access)) return false;
  if (source.property_document_id) return Boolean(documentReadable);
  if (source.source_access === 'private_document' || source.user_document_id ||
      ['user_document', 'ai_extraction'].includes(source.source_type)) return false;
  return source.source_access === 'property_reference';
};
