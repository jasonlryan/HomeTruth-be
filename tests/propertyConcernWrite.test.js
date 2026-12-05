"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createConcernWriteService } = require("../services/propertyConcernWrite");
function fixture() {
  const tables = {
    Property: [{ id: 7 }],
    PropertyConcern: [],
    ConcernAssociation: [],
    ConcernAssociationRevision: [],
  };
  const locks = [];
  const model = (name) => ({
    async findByPk(id, options) {
      locks.push([name, options.lock]);
      return tables[name].find((row) => row.id === id);
    },
    async findOne(options) {
      return (
        tables[name].find((row) => Object.entries(options.where).every(([k, v]) => row[k] === v)) ||
        null
      );
    },
    async create(value) {
      const row = {
        ...value,
        async update(values) {
          Object.assign(this, values);
          return this;
        },
      };
      tables[name].push(row);
      return row;
    },
  });
  let readable = true;
  const sequelize = {
    async transaction(callback) {
      const snapshot = Object.fromEntries(
        Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]),
      );
      try {
        return await callback({ LOCK: { UPDATE: "UPDATE" } });
      } catch (e) {
        Object.assign(tables, snapshot);
        throw e;
      }
    },
  };
  const service = createConcernWriteService({
    sequelize,
    models: Object.fromEntries(Object.keys(tables).map((name) => [name, model(name)])),
    now: () => new Date("2026-12-05T12:00:00Z"),
    async resolveContext({ principalId, propertyId, concernId }) {
      const concern = tables.PropertyConcern.find((row) => row.id === concernId);
      return {
        principalId,
        relationship: {
          user_id: principalId,
          property_id: propertyId,
          relationship_status: "active",
          permission_level: "contribute",
        },
        concern: { id: concern.id, propertyId, archived: !!concern.archived_at },
        source: {
          id: 3,
          documentId: 8,
          propertyDocumentId: 9,
          propertyId,
          readable,
          version: "v1",
          digest: "a".repeat(64),
          page: 1,
          start: 0,
          end: 10,
          text: "staining",
          sourceDate: "2026-01-10",
        },
      };
    },
  });
  const body = {
    title: "Staining",
    kind: "observation",
    assertion: "Staining observed",
    basis: "Survey passage refers to this staining",
    decision: "confirmed",
    eventDate: null,
    passage: { sourceId: 3, version: "v1", digest: "a".repeat(64), page: 1, start: 0, end: 10 },
    author: { status: "unknown" },
    expectedRevision: 0,
    idempotencyKey: "create-1",
  };
  return {
    service,
    body,
    tables,
    locks,
    revoke() {
      readable = false;
    },
  };
}
test("creation atomically anchors stable home concern with immutable review metadata", async () => {
  const f = fixture();
  const result = await f.service.createConcern(4, 7, f.body);
  assert.equal(result.revision, 1);
  assert.equal(f.tables.PropertyConcern.length, 1);
  assert.equal(f.tables.ConcernAssociationRevision[0].content.reviewedBy, 4);
  assert.equal(
    f.tables.ConcernAssociationRevision[0].content.reviewedAt,
    "2026-12-05T12:00:00.000Z",
  );
  assert.deepEqual(f.locks[0], ["Property", "UPDATE"]);
  assert.equal((await f.service.createConcern(4, 7, f.body)).replayed, true);
  assert.equal(f.tables.PropertyConcern.length, 1);
});
test("failed anchor rolls back concern and source withdrawal blocks receipt replay", async () => {
  const f = fixture();
  await assert.rejects(f.service.createConcern(4, 7, { ...f.body, decision: "disputed" }), {
    code: "reviewed_observation_anchor_required",
  });
  assert.equal(f.tables.PropertyConcern.length, 0);
  await f.service.createConcern(4, 7, f.body);
  f.revoke();
  await assert.rejects(f.service.createConcern(4, 7, f.body), { code: "evidence_unavailable" });
});
test("corrections preserve revision history and reject stale revision and superseded receipts", async () => {
  const f = fixture();
  const first = await f.service.createConcern(4, 7, f.body);
  const correction = {
    ...f.body,
    associationId: first.associationId,
    expectedRevision: 1,
    idempotencyKey: "correct-1",
    correctionReason: "Corrected interpretation",
    decision: "disputed",
  };
  const next = await f.service.reviewAssociation(4, 7, first.concernId, correction);
  assert.equal(next.revision, 2);
  assert.equal(f.tables.ConcernAssociationRevision.length, 2);
  assert.equal(f.tables.ConcernAssociationRevision[0].content.decision, "confirmed");
  assert.equal(f.tables.ConcernAssociationRevision[1].content.supersedesRevision, 1);
  await assert.rejects(
    f.service.reviewAssociation(4, 7, first.concernId, { ...correction, idempotencyKey: "stale" }),
    { code: "revision_conflict" },
  );
  await assert.rejects(f.service.createConcern(4, 7, f.body), { code: "superseded_revision" });
});
test("idempotency key cannot replay altered assertion or be reused for another write", async () => {
  const f = fixture();
  const first = await f.service.createConcern(4, 7, f.body);
  await assert.rejects(f.service.createConcern(4, 7, { ...f.body, assertion: "Different" }), {
    code: "idempotency_conflict",
  });
  await assert.rejects(f.service.reviewAssociation(4, 7, first.concernId, f.body), {
    code: "idempotency_conflict",
  });
});
test("another contributor cannot mutate a leaked concern or switch the original source", async () => {
  const f = fixture();
  const first = await f.service.createConcern(4, 7, f.body);
  const correction = {
    ...f.body,
    associationId: first.associationId,
    expectedRevision: 1,
    idempotencyKey: "correction",
    correctionReason: "review",
  };
  await assert.rejects(f.service.reviewAssociation(5, 7, first.concernId, correction), {
    code: "access_unavailable",
  });
  await assert.rejects(
    f.service.reviewAssociation(4, 7, first.concernId, {
      ...correction,
      passage: { ...f.body.passage, sourceId: 8 },
    }),
    { code: "association_source_mismatch" },
  );
  assert.equal(f.tables.ConcernAssociationRevision.length, 1);
});
test("malformed passage fails before querying any model", async () => {
  const f = fixture();
  await assert.rejects(f.service.createConcern(4, 7, { ...f.body, passage: {} }), {
    code: "invalid_source",
  });
  assert.equal(f.locks.length, 0);
});
