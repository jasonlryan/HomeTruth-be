"use strict";
const { ContractError } = require("./concernAssociationContract");
const actionId = "select_property_concern";
const storedReply = "Ask again to check the concern evidence you can currently access.";
function isConcernRequest(question) {
  return (
    typeof question === "string" &&
    !/\b(?:buyer|share|send|handover|manual|appliance|mortgage|rates|news)\b/i.test(question) &&
    /\b(?:what happened|what has happened|what did .+ say happened|what was done|has .+ (?:fixed|repaired)|(?:status|update|account|history) (?:of|on|about))\b/i.test(
      question,
    )
  );
}
const stop = new Set(
  "survey fixed repaired completed what happened has was were been done did say tell me it is any there have had about regarding concerning the a an to of on in my our this that home house property concern issue please status update history account with and for".split(
    " ",
  ),
);
const words = (text) =>
  [
    ...new Set(
      String(text)
        .toLowerCase()
        .match(/[a-z]{3,}/g) || [],
    ),
  ].filter((w) => !stop.has(w));
function matchesQuestion(account, question, title) {
  const tokens = words(question);
  const text = words(account.assertions.map((a) => a.assertion + " " + a.sourceText).join(" "));
  if (!tokens.length) return false;
  if (tokens.every((t) => text.includes(t))) return true;
  // A creator-authored label can resolve the question, but never supply an assertion.
  // At least one specific topic must independently survive in readable evidence.
  const label = words(title || "");
  return (
    tokens.length >= 2 &&
    tokens.every((t) => label.includes(t)) &&
    tokens.some((t) => text.includes(t))
  );
}
function render(account) {
  const lines = account.assertions.map((a, i) => {
    const label = {
      observation: "Observation",
      recorded_work: "Recorded work",
      inspection_observation: "Limited inspection observation",
    }[a.kind];
    const date = a.eventDate
      ? `${a.eventDate} (event date)`
      : a.sourceDate
        ? `${a.sourceDate} (source date; event date unknown)`
        : "Date unknown";
    const author =
      a.author.status === "unknown"
        ? "author unknown"
        : `${a.author.name} (${a.author.status.replaceAll("_", " ")})`;
    return (
      `${date} — ${label}${a.disputed ? " — disputed" : ""}: ${a.assertion} (${author}). [${i + 1}]` +
      (a.kind === "inspection_observation"
        ? ` Tested scope: ${a.testedScope}. Limits: ${a.limits}.`
        : "") +
      a.workflow
        .map(
          (t) =>
            ` Task ${t.taskId}: ${t.status}.` +
            t.quoteRequests
              .map(
                (q) =>
                  ` Quote request ${q.requestId}, revision ${q.revision}: ${q.status}.` +
                  (q.dispatches.length
                    ? ` Sent revision(s): ${q.dispatches.map((d) => d.revision).join(", ")}.`
                    : "") +
                  (q.proposal
                    ? ` ${q.proposal.synthetic ? "Simulated proposal" : "Contractor proposal"}: ${q.proposal.scope}; ${q.proposal.currency} ${q.proposal.amount}. This records a proposal.`
                    : ""),
              )
              .join(""),
        )
        .join("")
    );
  });
  const gaps = [
    !account.assertions.some((a) => a.kind === "recorded_work" && !a.disputed)
      ? "There is no currently readable, undisputed record of completed work."
      : "",
    !account.assertions.some((a) => a.kind === "inspection_observation" && !a.disputed)
      ? "There is no currently readable, undisputed later inspection observation."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    lines.join("\n\n") +
    "\n\n" +
    gaps +
    "\n\nThese are the currently readable reviewed records. They do not establish payment, permanent resolution or verification beyond the recorded inspection scope. Missing records may leave gaps."
  );
}
function createAskConcernService({
  models = require("../models"),
  accounts = require("./propertyConcernAccount"),
  resolver = require("./concernEvidenceResolver").createConcernEvidenceResolver({ models }),
  transaction = (callback) => require("../config/database").transaction(callback),
} = {}) {
  async function execute(
    principalId,
    propertyId,
    originalQuestion,
    concernId,
    onResult = async () => {},
  ) {
    principalId = Number(principalId);
    propertyId = Number(propertyId);
    await resolver.resolveAccess({ principalId, propertyId });
    const base = { originalQuestion, propertyId };
    const unavailable = () => ({
      ...base,
      status: "unavailable",
      assertions: [],
      assistantReply:
        "I don't have currently readable, reviewed evidence for that concern. I can't establish what happened or whether work was completed. The available evidence does not establish completion.",
    });
    const rows = await models.PropertyConcern.findAll({
      where: { property_id: propertyId, created_by_user_id: principalId, archived_at: null },
      attributes: ["id", "title"],
    });
    const candidates = [];
    for (const row of rows) {
      if (concernId && row.id !== concernId) continue;
      try {
        const account = await accounts.readAccount(principalId, propertyId, row.id);
        if (concernId || matchesQuestion(account, originalQuestion, row.title))
          candidates.push(account);
      } catch (error) {
        if (!(error instanceof ContractError) || error.statusCode !== 404) throw error;
      }
    }
    if (!candidates.length)
      return transaction(async (tx) => {
        const result = unavailable();
        await onResult(result, tx);
        return result;
      });
    // Re-read the complete candidate set immediately before releasing any labels or answer.
    return transaction(async (tx) => {
      await resolver.resolveAccess({ principalId, propertyId, transaction: tx, lock: true });
      const current = [];
      for (const a of candidates) {
        try {
          const fresh = await accounts.readAccount(principalId, propertyId, a.concernId, tx);
          const row = await models.PropertyConcern.findOne({
            where: {
              id: a.concernId,
              property_id: propertyId,
              created_by_user_id: principalId,
              archived_at: null,
            },
            transaction: tx,
            lock: tx.LOCK.UPDATE,
          });
          if (row && (concernId || matchesQuestion(fresh, originalQuestion, row.title)))
            current.push(fresh);
        } catch (error) {
          if (!(error instanceof ContractError) || error.statusCode !== 404) throw error;
        }
      }
      const finish = async (result) => {
        await onResult(result, tx);
        return result;
      };
      if (!current.length) return finish(unavailable());
      const labels = current.map(
        (a) =>
          a.assertions[0].assertion +
          " — " +
          (a.assertions[0].eventDate || a.assertions[0].sourceDate || "date unknown") +
          ", document " +
          a.assertions[0].passage.documentId +
          ", page " +
          a.assertions[0].passage.page,
      );
      if (current.length > 1 && new Set(labels).size !== current.length)
        return finish({
          ...unavailable(),
          assistantReply:
            "More than one currently readable concern matches, but their evidence does not distinguish them. Which source or event date do you mean?",
        });
      if (current.length > 1)
        return finish({
          ...base,
          status: "clarification",
          assertions: [],
          assistantReply: "Which concern do you mean?",
          action: {
            actionId,
            propertyId,
            options: current.map((a) => ({
              concernId: a.concernId,
              label: labels[current.indexOf(a)],
            })),
          },
        });
      return finish({
        ...base,
        ...current[0],
        status: "answered",
        sources: current[0].assertions.map((a, i) => ({
          citationNumber: i + 1,
          excerpt: a.sourceText,
          documentId: a.passage.documentId,
          documentName: a.documentName,
          pageNumber: a.passage.page,
          locator: a.passage,
        })),
        assistantReply: render(current[0]),
      });
    });
  }
  return { execute };
}
module.exports = {
  isConcernRequest,
  actionId,
  storedReply,
  render,
  createAskConcernService,
  execute: (...args) => createAskConcernService().execute(...args),
};
