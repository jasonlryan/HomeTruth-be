"use strict";

const VALUES = ["unknown", "property_shared", "source_required"];
const SHARED_ORIGINS = ["manual", "system"];
const EVIDENCE_VALUES = ["unknown", "property_reference", "private_document"];

// This is a classification, not an authorisation grant or retained source text.
// Only an explicit current writer can declare an unsourced property-wide fact.
function forInsert(record) {
  if (record.evidence_source_id || ["ocr", "ai"].includes(record.created_from)) return "source_required";
  if (record.source_access === "source_required") return "source_required";
  if (record.source_access === "property_shared" && SHARED_ORIGINS.includes(record.created_from || "manual")) {
    return "property_shared";
  }
  return "unknown";
}

function forUpdate(previous, record) {
  if (previous?.source_access === "source_required" || previous?.evidence_source_id) return "source_required";
  const classification = forInsert(record);
  if (classification === "source_required") return classification;
  // An ambiguous stored value needs an explicit replacement, not a status edit.
  if (previous?.source_access !== "property_shared" && classification === "property_shared") return "unknown";
  return classification;
}

function deliberateFact(record) {
  return forInsert({...record, source_access: "property_shared"});
}

function evidenceForInsert(record) {
  if (record.property_document_id || record.user_document_id ||
      ["user_document", "ai_extraction"].includes(record.source_type) ||
      record.source_access === "private_document") return "private_document";
  return record.source_access === "property_reference" ? "property_reference" : "unknown";
}

function evidenceForUpdate(previous, record) {
  if (previous?.source_access === "private_document" || previous?.property_document_id || previous?.user_document_id) return "private_document";
  const classification = evidenceForInsert(record);
  if (classification === "private_document") return classification;
  if (previous?.source_access !== "property_reference" && classification === "property_reference") return "unknown";
  return classification;
}

function deliberateEvidence(record) {
  return evidenceForInsert({...record, source_access: "property_reference"});
}

module.exports = {VALUES, EVIDENCE_VALUES, forInsert, forUpdate, deliberateFact,
  evidenceForInsert, evidenceForUpdate, deliberateEvidence};
