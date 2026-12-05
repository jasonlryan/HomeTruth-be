"use strict";
const { ContractError, validateContent, checkAccess } = require("./concernAssociationContract");
const { createConcernEvidenceResolver } = require("./concernEvidenceResolver");
const plain = (row) => (row?.toJSON ? row.toJSON() : row);
function matchesPassage(snapshot, source, passage) {
  return (
    snapshot &&
    snapshot.documentId === source.documentId &&
    snapshot.evidenceSourceId === passage.sourceId &&
    snapshot.digest === passage.digest &&
    snapshot.pageNumber === passage.page &&
    snapshot.start === passage.start &&
    snapshot.end === passage.end
  );
}
function createConcernAccountService({
  sequelize = require("../config/database"),
  models = { ...require("../models"), ...require("../models/quoteRequest") },
  resolver = createConcernEvidenceResolver({ models }),
} = {}) {
  async function workflow(principalId, propertyId, association, source, transaction) {
    if (association.kind !== "observation") return [];
    const lock = transaction.LOCK.UPDATE;
    const tasks = await models.PropertyTask.findAll({
      where: {
        property_id: propertyId,
        assigned_user_id: principalId,
        source_type: "manual",
        source_model: "EvidenceSource",
        source_id: association.passage.sourceId,
      },
      transaction,
      lock,
    });
    const result = [];
    for (const task of tasks) {
      const requests = await models.QuoteRequest.findAll({
        where: {
          property_id: propertyId,
          task_id: task.id,
          created_by_user_id: principalId,
          evidence_source_id: association.passage.sourceId,
          source_cycle: "survey",
        },
        transaction,
        lock,
      });
      const quotes = [];
      for (const request of requests) {
        const snapshot = request.evidence_snapshot;
        const p = association.passage;
        if (!matchesPassage(snapshot, source, p)) continue;
        const dispatches = await models.QuoteDispatch.findAll({
          where: { quote_request_id: request.id },
          transaction,
          lock,
        });
        // A dispatch records its own sent revision; a newer draft is not that delivery.
        const sent = dispatches.filter(
          (delivery) =>
            matchesPassage(delivery.payload?.evidence, source, p) &&
            Number.isSafeInteger(delivery.revision) &&
            delivery.revision > 0 &&
            delivery.revision <= request.revision &&
            (delivery.reconciled_outcome || delivery.outcome) === "sent",
        );
        const reply = await models.ContractorQuotation.findOne({
          where: { quote_request_id: request.id },
          transaction,
          lock,
        });
        const matched = reply && sent.find((d) => d.id === reply.dispatch_id);
        quotes.push({
          requestId: request.id,
          revision: request.revision,
          approvedRevision: request.approved_revision,
          status: request.status,
          dispatches: sent.map((d) => ({
            id: d.id,
            revision: d.revision,
            recordedAt: d.createdAt || null,
            outcome: d.reconciled_outcome || d.outcome,
            synthetic: d.payload?.synthetic === true,
          })),
          ...(matched
            ? {
                proposal: {
                  scope: reply.scope,
                  amount: reply.amount,
                  currency: reply.currency,
                  synthetic: reply.synthetic,
                  dispatchId: matched.id,
                  revision: matched.revision,
                  recordedAt: reply.createdAt || null,
                },
              }
            : {}),
        });
      }
      result.push({
        taskId: task.id,
        status: task.status,
        recordedAt: task.createdAt || null,
        quoteRequests: quotes,
      });
    }
    return result;
  }
  async function readAccount(principalId, propertyId, concernId, existingTransaction) {
    const read = async (transaction) => {
      // One final locked batch covers all sources and associations, rather than
      // accepting sequential per-source snapshots with different access epochs.
      await resolver.resolveAccess({ principalId, propertyId, transaction, lock: true });
      const concern = await models.PropertyConcern.findOne({
        where: { id: concernId, property_id: propertyId, created_by_user_id: principalId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!concern || concern.archived_at) throw new ContractError("evidence_unavailable", 404);
      const rows = await models.ConcernAssociation.findAll({
        where: { concern_id: concernId, property_id: propertyId },
        order: [["id", "ASC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const assertions = [];
      for (const row of rows) {
        const a = plain(row).content;
        if (
          !a ||
          !["confirmed", "disputed"].includes(a.decision) ||
          a.revision !== row.revision ||
          a.propertyId !== propertyId ||
          a.concernId !== concernId ||
          !Number.isSafeInteger(a.reviewedBy) ||
          a.reviewedBy < 1 ||
          !a.reviewedAt ||
          Number.isNaN(Date.parse(a.reviewedAt))
        )
          continue;
        try {
          const context = await resolver.resolveContext({
            principalId,
            propertyId,
            concernId,
            passage: a.passage,
            transaction,
            lock: true,
          });
          checkAccess(context, propertyId);
          if (
            a.passage.documentId !== context.source.documentId ||
            a.passage.propertyDocumentId !== context.source.propertyDocumentId
          )
            continue;
          const checked = validateContent(a, context);
          assertions.push({
            associationId: row.id,
            kind: checked.kind,
            assertion: checked.assertion,
            eventDate: checked.eventDate,
            sourceDate: checked.sourceDate,
            author: checked.author,
            passage: {
              ...checked.passage,
              documentId: context.source.documentId,
              propertyDocumentId: context.source.propertyDocumentId,
            },
            ...(checked.kind === "inspection_observation"
              ? { testedScope: checked.testedScope, limits: checked.limits }
              : {}),
            revision: row.revision,
            disputed: a.decision === "disputed",
            sourceText: context.source.text,
            documentName: context.source.documentName,
            workflow:
              a.decision === "confirmed"
                ? await workflow(principalId, propertyId, a, context.source, transaction)
                : [],
          });
        } catch (error) {
          if (!(error instanceof ContractError)) throw error;
        }
      }
      if (!assertions.length) throw new ContractError("evidence_unavailable", 404);
      // The label may itself contain the withdrawn observation. Return only the
      // stable identifier and individually authorised source-backed assertions.
      assertions.sort(
        (a, b) =>
          (a.eventDate || a.sourceDate || "9999-99-99").localeCompare(
            b.eventDate || b.sourceDate || "9999-99-99",
          ) || String(a.associationId).localeCompare(String(b.associationId)),
      );
      return { concernId, propertyId, assertions };
    };
    return existingTransaction ? read(existingTransaction) : sequelize.transaction(read);
  }
  return { readAccount };
}
module.exports = {
  createConcernAccountService,
  readAccount: (...args) => createConcernAccountService().readAccount(...args),
};
