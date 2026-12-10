"use strict";

function isSaleRequest(message) {
  return typeof message === "string" && /\b(?:sale|transfer)\b/i.test(message) &&
    /\b(?:includes?|included|excludes?|excluded|covers?|covered)\b/i.test(message) &&
    /\b(?:flat|garage|titles?)\b/i.test(message) && !/\bgarage sale\b/i.test(message);
}

// Title coverage and the owner's transfer intent are distinct assertions. Neither
// can supply the other; ambiguous or incomplete records always remain unresolved.
function review(facts, propertyId) {
  const today = new Date().toISOString().slice(0,10);
  const relevant = facts.filter(f => f.factNamespace === "title_review");
  const valid = f => f.isCurrent !== false && (!f.validFrom || f.validFrom <= today) && (!f.validTo || f.validTo >= today);
  const components = ["flat", "garage"].map(component => {
    const rows = relevant.filter(f => f.value?.component === component);
    const titles = rows.filter(f => f.factType === "component_coverage" &&
      valid(f) && f.verificationStatus === "evidence_verified" && f.evidenceSource &&
      f.value?.titleNumber && f.evidenceSource.excerpt && f.evidenceSource.sourceName);
    const intents = rows.filter(f => f.factType === "transfer_intent" &&
      valid(f) && ["user_confirmed", "evidence_verified"].includes(f.verificationStatus));
    const title = titles.length === 1 && rows.filter(f => f.factType === "component_coverage").length === 1 ? titles[0] : null;
    const intent = intents.length === 1 && rows.filter(f => f.factType === "transfer_intent").length === 1 ? intents[0] : null;
    const outcome = title && intent && title.value.titleNumber === intent.value.titleNumber &&
      ["included", "excluded"].includes(intent.value.intent) ? intent.value.intent : "unresolved";
    const sources = title ? [{factId:title.id,label:title.evidenceSource.sourceName,
      date:title.evidenceSource.sourceDate,type:title.evidenceSource.sourceType,
      excerpt:title.evidenceSource.excerpt}] : [];
    const answer = outcome === "unresolved"
      ? `I cannot establish whether the ${component} is included: I need one readable, verified title record and a matching, explicit transfer intent.`
      : `The recorded sale ${outcome === "included" ? "includes" : "excludes"} the ${component} under title ${title.value.titleNumber}.`;
    return {component,outcome,verificationStatus:outcome === "unresolved" ? "unresolved" : "evidence_verified",
      ...(outcome !== "unresolved" ? {titleNumber:title.value.titleNumber} : {}),sources,
      intentFactId:intent?.id || null,transferIntent:intent?.value.intent || null,answer};
  });
  const synthetic = relevant.some(f => f.value?.synthetic === true);
  const scope = "HomeTruth-only homeowner review; not a legal ownership determination";
  const assistantReply = (synthetic ? "Synthetic demonstration records.\n\n" : "") + components.map(c =>
    c.answer + c.sources.map(s => `\nSource: ${s.label}${s.date ? ` (${s.date})` : ""}, fact ${s.factId}: “${s.excerpt}”`).join("") +
    (c.intentFactId ? `\nTransfer intent: ${c.transferIntent} (separately confirmed record, fact ${c.intentFactId}).` : "")
  ).join("\n\n") + `\n\n${scope}.`;
  return {propertyId,synthetic,scope,components,assistantReply};
}
async function execute(userId, propertyId, message) {
  if (!isSaleRequest(message)) return null;
  const {facts} = await require("./propertyFactService").listPropertyFacts(userId, propertyId);
  return review(facts, Number(propertyId));
}
module.exports = {isSaleRequest,review,execute};
