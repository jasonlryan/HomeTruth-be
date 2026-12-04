"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const createService = require("../services/homeItemService");

function fixture() {
  const people = [
    {
      id: 11,
      user_id: 1,
      relationship_status: "active",
      permission_level: "manage",
      access_revision: 1,
    },
    {
      id: 12,
      user_id: 2,
      relationship_status: "active",
      permission_level: "read",
      access_revision: 1,
    },
    {
      id: 13,
      user_id: 3,
      relationship_status: "active",
      permission_level: "manage",
      access_revision: 1,
    },
  ];
  const rows = [
    {
      id: 20,
      property_id: 10,
      created_by_user_id: 1,
      createdAt: "2020-01-01",
      archived: false,
      version: 1,
      record: {
        name: "Private household boiler",
        identity: { method: "manual" },
        purchase: { price: { amount: 360, currency: "GBP" } },
        history: [
          {
            providerContact: { email: "prior-provider@example.invalid" },
            description: "Prior household work",
          },
        ],
      },
    },
  ];
  const snapshots = [
    {
      relationship_id: 12,
      relationship_version: "1",
      cutover_at: "2026-01-01",
    },
  ];
  const audiences = [];
  let reminderReadable = false;
  const matches = (row, where) =>
    Object.entries(where).every(([key, value]) => (Array.isArray(value) ? value.includes(row[key]) : row[key] === value));
  const service = createService({
    Item: {
      findOne: async ({ where }) => rows.find((row) => matches(row, where)),
      findAll: async ({ where }) => rows.filter((row) => matches(row, where)),
      findOrCreate: async () => [rows[0], false],
    },
    Person: {
      findOne: async ({ where }) =>
        people.find((row) => row.user_id === where.user_id),
    },
    Evidence: { findAll: async () => [] },
    Document: { findAll: async () => [] },
    Task: {
      findOne: async () => ({
        id: 40,
        metadata: { source: "Private prior cycle" },
      }),
    },
    taskVisibility: async () => reminderReadable,
    householdModels: {
      LegacyAccess: {
        findOne: async ({ where }) =>
          snapshots.find(
            (row) => row.relationship_id === where.relationship_id,
          ),
      },
      Audience: {
        findAll: async ({ where }) =>
          audiences.filter((row) => matches(row, where)),
      },
    },
  });
  return {
    service,
    people,
    rows,
    snapshots,
    audiences,
    showReminder: () => {
      reminderReadable = true;
    },
  };
}

test("existing author and cutover household retain item access; late owner cannot inherit financial/work records", async () => {
  const f = fixture();
  assert.equal(
    (await f.service.get(1, 10, 20)).record.purchase.price.amount,
    360,
  );
  assert.equal((await f.service.get(2, 10, 20)).record.history.length, 1);
  assert.deepEqual(await f.service.list(3, 10), []);
  await assert.rejects(f.service.get(3, 10, 20), { statusCode: 404 });
  await assert.rejects(f.service.find(3, 10, 20, true), { statusCode: 404 });
  // A guessed/reused property-scoped request key must not bypass item access.
  await assert.rejects(
    f.service.create(3, 10, {
      requestKey: "e99d6b94-a656-4591-b78f-cdeab470c315",
      record: {
        name: "Boiler",
        category: "system",
        identity: { method: "manual" },
        purchase: {},
        warranty: {},
        values: {},
        history: [],
      },
    }),
    { statusCode: 404 },
  );
});

test("effective dates and changed relationship version deny access on every request", async () => {
  const f = fixture();
  f.people[0].end_date = "2000-01-01";
  await assert.rejects(f.service.get(1, 10, 20), { statusCode: 404 });
  f.people[0].end_date = null;
  f.people[0].start_date = "2999-01-01";
  await assert.rejects(f.service.list(1, 10), { statusCode: 404 });
  f.people[1].access_revision = 2;
  await assert.rejects(f.service.get(2, 10, 20), { statusCode: 404 });
});

test("post-cutover item audience is exact to record and relationship revision", async () => {
  const f = fixture();
  f.rows[0].createdAt = "2026-06-01";
  await assert.rejects(f.service.get(2, 10, 20), { statusCode: 404 });
  f.audiences.push({
    record_model: "HomeItem",
    record_id: 20,
    property_id: 10,
    relationship_id: 12,
    relationship_version: "1",
  });
  assert.equal((await f.service.list(2, 10)).length, 1);
  f.people[1].access_revision = 2;
  assert.deepEqual(await f.service.list(2, 10), []);
});

test("direct item get applies task source access before exposing a service reminder", async () => {
  const f = fixture();
  assert.equal((await f.service.get(1, 10, 20)).serviceReminder, null);
  f.showReminder();
  assert.equal((await f.service.get(1, 10, 20)).serviceReminder.id, 40);
});
