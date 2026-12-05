"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createConcernAccountService } = require("../services/propertyConcernAccount");
const { createConcernEvidenceResolver } = require("../services/concernEvidenceResolver");
function fixture() {
  const digest = "a".repeat(64);
  const association = (id) => ({
    id,
    revision: 1,
    content: {
      propertyId: 1,
      concernId: "c",
      revision: 1,
      reviewedBy: 7,
      reviewedAt: "2026-12-05",
      kind: "recorded_work",
      assertion: `Account ${id}`,
      basis: "Reviewed specific finding",
      decision: "confirmed",
      eventDate: null,
      author: { status: "unknown" },
      passage: {
        documentId: 8,
        propertyDocumentId: 9,
        sourceId: id,
        version: "v1",
        digest,
        page: 1,
        start: 0,
        end: 5,
      },
    },
  });
  let lost = new Set();
  const models = {
    PropertyConcern: {
      findOne: async ({ where }) =>
        where.created_by_user_id === 7
          ? { id: "c", property_id: 1, title: "SECRET withdrawn staining" }
          : null,
    },
    ConcernAssociation: { findAll: async () => [association(1), association(2)] },
  };
  const resolver = {
    resolveAccess: async () => ({}),
    resolveContext: async ({ passage }) => ({
      principalId: 7,
      concern: { id: "c", propertyId: 1 },
      relationship: {
        user_id: 7,
        property_id: 1,
        permission_level: "read",
        relationship_status: "active",
      },
      source: {
        ...passage,
        id: passage.sourceId,
        documentId: 8,
        propertyDocumentId: 9,
        propertyId: 1,
        readable: !lost.has(passage.sourceId),
        text: "Proof",
        sourceDate: null,
      },
    }),
  };
  const service = createConcernAccountService({
    models,
    resolver,
    sequelize: { transaction: (fn) => fn({ LOCK: { UPDATE: "UPDATE" } }) },
  });
  return { service, lost, models };
}
test("withdrawn original source suppresses only its assertion and never releases concern label", async () => {
  const { service, lost } = fixture();
  lost.add(1);
  const result = await service.readAccount(7, 1, "c");
  assert.deepEqual(
    result.assertions.map((a) => a.associationId),
    [2],
  );
  assert.equal(JSON.stringify(result).includes("SECRET"), false);
  lost.add(2);
  await assert.rejects(service.readAccount(7, 1, "c"), (e) => e.statusCode === 404);
});
test("current disputed evidence remains explicitly disputed without definitive workflow", async () => {
  const { service, models } = fixture();
  const rows = await models.ConcernAssociation.findAll();
  rows[0].content.decision = "disputed";
  models.ConcernAssociation.findAll = async () => rows;
  const result = await service.readAccount(7, 1, "c");
  assert.equal(result.assertions[0].disputed, true);
  assert.deepEqual(result.assertions[0].workflow, []);
});
test("source resolver checks active property link, uploader and current PDF digest", async () => {
  const source = {
    id: 4,
    property_id: 1,
    user_document_id: 8,
    property_document_id: 9,
    source_access: "private_document",
    page_number: 1,
    locator: { digest: "a".repeat(64), start: 0, end: 5 },
  };
  let document = { id: 8 };
  let matches = true;
  let pageReads = 0;
  const resolver = createConcernEvidenceResolver({
    models: {
      EvidenceSource: { findOne: async () => source },
      PropertyDocument: { findOne: async () => ({ id: 9 }) },
      UserDocument: {
        findOne: async ({ where }) => {
          assert.equal(where.user_id, 7);
          return document;
        },
      },
    },
    survey: {
      getPage: async () => {
        pageReads++;
        return { digest: source.locator.digest, text: "Proof" };
      },
      selectionMatchesPage: () => matches,
    },
  });
  const input = { principalId: 7, propertyId: 1, sourceId: 4 };
  assert.equal((await resolver.resolveSource(input)).version, `sha256:${source.locator.digest}`);
  matches = false;
  await assert.rejects(resolver.resolveSource(input), (e) => e.statusCode === 404);
  document = null;
  await assert.rejects(resolver.resolveSource(input), (e) => e.statusCode === 404);
  assert.equal(pageReads, 2);
});
test("workflow follows exact source and sent revision; mismatched dispatch cannot release proposal", async () => {
  const { service, models } = fixture();
  const rows = await models.ConcernAssociation.findAll();
  rows[0].content.kind = "observation";
  models.ConcernAssociation.findAll = async () => [rows[0]];
  const snapshot = {
    documentId: 8,
    evidenceSourceId: 1,
    digest: "a".repeat(64),
    pageNumber: 1,
    start: 0,
    end: 5,
  };
  models.PropertyTask = {
    findAll: async ({ where }) => {
      assert.equal(where.assigned_user_id, 7);
      assert.equal(where.source_type, "manual");
      return [{ id: 3, status: "open" }];
    },
  };
  models.QuoteRequest = {
    findAll: async () => [
      { id: 6, revision: 2, approved_revision: 2, status: "sent", evidence_snapshot: snapshot },
    ],
  };
  const delivery = {
    id: 9,
    revision: 1,
    outcome: "sent",
    payload: { evidence: { ...snapshot }, synthetic: true },
  };
  models.QuoteDispatch = { findAll: async () => [delivery] };
  models.ContractorQuotation = {
    findOne: async () => ({
      dispatch_id: 9,
      scope: "Proposed work only",
      amount: "120",
      currency: "GBP",
      synthetic: true,
    }),
  };
  let result = await service.readAccount(7, 1, "c");
  assert.equal(result.assertions[0].workflow[0].quoteRequests[0].proposal.revision, 1);
  assert.equal("basis" in result.assertions[0], false);
  delivery.payload.evidence.digest = "b".repeat(64);
  result = await service.readAccount(7, 1, "c");
  assert.equal(result.assertions[0].workflow[0].quoteRequests[0].proposal, undefined);
  delivery.payload.evidence.digest = snapshot.digest;
  delivery.revision = 3;
  result = await service.readAccount(7, 1, "c");
  assert.equal(result.assertions[0].workflow[0].quoteRequests[0].proposal, undefined);
});

test("a different home member cannot read the original reviewer’s private account", async () => {
  const { service } = fixture();
  await assert.rejects(service.readAccount(8, 1, "c"), (e) => e.statusCode === 404);
});

test("a rebound document link suppresses the previous assertion even if the page digest matches", async () => {
  const { service, models } = fixture();
  const rows = await models.ConcernAssociation.findAll();
  rows[0].content.passage.propertyDocumentId = 42;
  models.ConcernAssociation.findAll = async () => rows;
  const result = await service.readAccount(7, 1, "c");
  assert.deepEqual(
    result.assertions.map((a) => a.associationId),
    [2],
  );
});
