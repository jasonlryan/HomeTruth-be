"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const policy = require("../services/propertyHouseholdAccess");
function fixture() {
  const relationship = {
    id: 1,
    user_id: 1,
    property_id: 10,
    access_revision: 1,
    relationship_status: "active",
    permission_level: "manage",
  };
  const snapshot = {
    relationship_id: 1,
    relationship_version: "1",
    cutover_at: "2026-12-04T10:00:00Z",
  };
  const audiences = [];
  const models = {
    PropertyPerson: { findOne: async () => relationship },
    LegacyAccess: { findOne: async () => snapshot },
    Audience: {
      findAll: async ({ where }) =>
        audiences.filter((r) =>
          Object.entries(where).every(([key, v]) =>
            Array.isArray(v) ? v.includes(r[key]) : r[key] === v,
          ),
        ),
    },
  };
  const read = (record, kind) => policy(models, 1, 10).shared(record, kind);
  return { relationship, snapshot, audiences, read };
}
test("bounded legacy access preserves existing co-owner reads and excludes later null/backdated/same-day owners", async () => {
  const f = fixture();
  const record = { id: 20, createdAt: "2026-12-03" };
  assert.equal(await f.read(record), true);
  f.snapshot.relationship_id = 99; // Simulate no matching snapshot for a new relationship.
  f.relationship.id = 2;
  f.snapshot.relationship_version = "0";
  assert.equal(await f.read(record), false);
  f.relationship.start_date = "2020-01-01";
  assert.equal(await f.read(record), false);
});
test("post-cutover records need an explicit captured audience; contemporaneous system records are shared", async () => {
  const f = fixture();
  const record = { id: 20, createdAt: "2026-12-04T12:00:00Z" };
  assert.equal(await f.read(record, "PropertyTask"), false);
  f.audiences.push({
    record_model: "PropertyTask",
    record_id: 20,
    property_id: 10,
    relationship_id: 1,
    relationship_version: "1",
  });
  assert.equal(await f.read(record, "PropertyTask"), true);
  f.relationship.id = 2;
  assert.equal(await f.read(record, "PropertyTask"), false);
});
test("role and permission lifecycle revisions prevent same-second privilege resurrection", async () => {
  const f = fixture();
  const record = { id: 20, createdAt: "2026-12-03" };
  f.relationship.relationship_status = "ended";
  assert.equal(await f.read(record), false);
  f.relationship.relationship_status = "active";
  f.relationship.access_revision = 3;
  assert.equal(await f.read(record), false);
});
test("a new owner always sees their own newly authored record while unrelated history stays denied", async () => {
  const f = fixture();
  f.relationship.id = 2;
  f.relationship.access_revision = 2;
  assert.equal(
    await f.read({
      id: 20,
      createdAt: "2026-12-04T12:00:00Z",
      created_by_user_id: 1,
    }),
    true,
  );
  assert.equal(await f.read({ id: 21, createdAt: "2026-12-03" }), false);
});
