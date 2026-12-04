"use strict";
const crypto = require("node:crypto");
const actionId = "review_home_handover";
function intent(message) {
  const text = String(message || "").trim();
  if (/^remember\b/i.test(text) && /\b(?:plan|garden|this home)\b/i.test(text))
    return { kind: "plan", text };
  const record =
    /^add\s+(.+?)\s+to\s+(?:(?:the|my|our)\s+)?home record[.!]?$/i.exec(text);
  if (record) {
    const parts = record[1].split(
      /(?:;\s*care(?: instructions)?\s*:|\s+and care instructions\s*:)/i,
    );
    if (parts.length === 2 && parts.every((part) => part.trim()))
      return {
        kind: "record",
        text: record[1],
        work: parts[0].trim(),
        care: parts[1].trim(),
      };
    if (/\b(?:its|the) care instructions\b/i.test(record[1]))
      return { kind: "missing_care" };
    return { kind: "record", text: record[1], work: record[1] };
  }
  if (
    !/\b(?:do not|dont|don't|never|not to)\b/i.test(text) &&
    /^(?:please )?(?:(?:tell|show|give|send|share|pass|let)\b.*\b(?:buyer|incoming owner|new owner)\b|(?:prepare|review|show) (?:my |the )?(?:home )?handover[.!]?$)/i.test(
      text,
    )
  )
    return { kind: "review", text };
  return null;
}
function topicTokens(text) {
  const stop = new Set([
    "tell",
    "show",
    "give",
    "send",
    "share",
    "pass",
    "please",
    "buyer",
    "incoming",
    "owner",
    "new",
    "what",
    "was",
    "done",
    "about",
    "regarding",
    "with",
    "from",
    "that",
    "this",
    "there",
    "their",
    "home",
    "handover",
    "work",
    "record",
    "completed",
    "the",
    "and",
    "for",
    "our",
    "your",
    "know",
    "them",
    "into",
    "which",
    "instructions",
    "care",
    "dated",
    "during",
  ]);
  return [
    ...new Set(
      String(text || "")
        .toLowerCase()
        .match(/[a-z]{3,}/g) || [],
    ),
  ].filter((word) => !stop.has(word));
}
async function execute(userId, propertyId, message) {
  const requested = intent(message);
  if (!requested) return null;
  if (requested.kind === "missing_care")
    return {
      assistantReply:
        "What care instructions should I record alongside the completed work?",
    };
  const service = require("./homeHandoverService");
  const key =
    "ask:" +
    crypto
      .createHash("sha256")
      .update(JSON.stringify([userId, propertyId, message]))
      .digest("hex");
  if (requested.kind === "plan")
    await service.savePlan(userId, propertyId, {
      idempotencyKey: key,
      text: requested.text,
    });
  if (
    requested.kind === "record" &&
    /(?:£|\bGBP\s*\d|\b(?:paid|spent|budget|invoice|receipt|quote|do not|dont|don't)\b|["“”])/i.test(
      requested.text,
    )
  )
    return {
      assistantReply:
        "Please state the completed work and care separately from any amount or private document. Cost and documents stay private unless selected for handover.",
    };
  if (requested.kind === "record")
    await service.record(userId, propertyId, {
      idempotencyKey: key,
      work: requested.work,
      ...(requested.care ? { care: requested.care } : {}),
    });
  let scope = {};
  if (requested.kind === "review") {
    const workspace = await service.workspace(userId, propertyId);
    const tokens = topicTokens(requested.text);
    const documents = tokens.length
      ? await service.discoveryDocuments(userId, propertyId)
      : [];
    const context = [];
    for (const document of documents) {
      const text = String(document.text_content || "").toLowerCase();
      for (const token of tokens) {
        const at = text.indexOf(token);
        if (at >= 0)
          context.push(
            text.slice(Math.max(0, at - 180), at + token.length + 180),
          );
      }
    }
    const scored = workspace.statements.map((statement) => {
      const content = statement.fields
        .filter((field) => ["work", "care"].includes(field.kind))
        .map((field) => String(field.value))
        .join(" ")
        .toLowerCase();
      const direct =
        tokens.filter((token) => content.includes(token)).length * 10;
      const words = topicTokens(content);
      const supported = context.length
        ? words.filter((word) =>
            context.some((passage) => passage.includes(word)),
          ).length
        : 0;
      return { statement, score: direct + supported };
    });
    const best = Math.max(0, ...scored.map((candidate) => candidate.score));
    const statements = scored
      .filter((candidate) => candidate.score > 0 && candidate.score === best)
      .map((candidate) => candidate.statement);
    const buyers = workspace.recipients.filter(
      (person) => person.relationshipType === "buyer",
    );
    if (statements.length === 1) scope.statementId = statements[0].id;
    if (tokens.length && statements.length !== 1)
      return {
        assistantReply:
          "Choose the completed work to include in this handover.",
        action: {
          actionId,
          propertyId: Number(propertyId),
          statementIds: statements.map((x) => x.id),
          requireStatementSelection: true,
        },
      };
    if (buyers.length === 1) scope.recipientUserId = buyers[0].id;
  }
  return {
    assistantReply:
      requested.kind === "plan"
        ? "I saved your private plan for this home."
        : requested.kind === "record"
          ? "I added your attributed statement to the home record. You can review the exact fields before a handover."
          : "Review the selected fields and named recipient in your home handover.",
    action: { actionId, propertyId: Number(propertyId), ...scope },
  };
}
module.exports = { actionId, intent, execute, topicTokens };
