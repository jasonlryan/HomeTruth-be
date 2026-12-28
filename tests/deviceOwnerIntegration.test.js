const { test } = require("node:test"),
  assert = require("node:assert/strict");
const createService = require("../services/homeItemService");
const { fixture } = require("./fixtures/devicePilot");
function ownerFixture() {
  const source = fixture().items[20],
    row = {
      ...source,
      version: 1,
      record: {
        ...source.record,
        name: "LeakBot synthetic device",
        category: "device",
        identity: {
          brand: "LeakBot",
          model: "Synthetic scenario",
          method: "manual",
        },
        history: [],
      },
    };
  const Item = {
    findOne: async ({ where }) =>
      where.id === row.id && where.property_id === row.property_id ? row : null,
    findAll: async () => [row],
    findOrCreate: async () => [row, false],
    update: async (changes) => {
      Object.assign(row, changes);
      return [1];
    },
  };
  const Person = {
    findOne: async ({ where }) =>
      where.user_id === row.created_by_user_id
        ? {
            id: 1,
            user_id: where.user_id,
            permission_level: "admin",
            relationship_status: "active",
            access_revision: 1,
          }
        : null,
  };
  const service = createService({
    Item,
    Person,
    Evidence: { findAll: async () => [] },
    Document: { findAll: async () => [] },
    PropertyDocument: { findAll: async () => [] },
    householdModels: {
      LegacyAccess: { findOne: async () => null },
      Audience: { findAll: async () => [] },
    },
  });
  return { row, service, user: row.created_by_user_id, home: row.property_id };
}
test("list, detail and create never expose raw device metadata; missing evidence withholds derived state", async () => {
  const f = ownerFixture(),
    list = await f.service.list(f.user, f.home),
    detail = await f.service.get(f.user, f.home, f.row.id);
  for (const response of [
    list[0],
    detail,
    await f.service.create(f.user, f.home, {
      requestKey: "00000000-0000-4000-a000-000000000001",
      record: {
        name: "Device",
        category: "device",
        identity: { method: "manual" },
        history: [],
      },
    }),
  ]) {
    assert(!("deviceJourney" in response.record));
    assert(!("devicePilotObservation" in response.record));
    assert(!JSON.stringify(response.record).includes("Private source"));
  }
  assert.equal(detail.deviceJourney.status, "source_unavailable");
  assert(
    detail.deviceJourney.events.every(
      (e) => e.source.state === "unavailable" && e.occurredAt === null,
    ),
  );
  await assert.rejects(() => f.service.get(999, f.home, f.row.id));
});
test("normal identity edits preserve readonly source proof and cannot forge a lifecycle", async () => {
  const f = ownerFixture(),
    before = structuredClone(f.row.record.deviceJourney),
    editable = (await f.service.get(f.user, f.home, f.row.id)).record;
  const updated = await f.service.update(f.user, f.home, f.row.id, {
    version: 1,
    record: { ...editable, name: "Renamed device" },
  });
  assert.equal(updated.record.name, "Renamed device");
  assert.deepEqual(f.row.record.deviceJourney, before);
  assert(!("deviceJourney" in updated.record));
  assert(!("devicePilotObservation" in updated.record));
  await assert.rejects(() =>
    f.service.update(f.user, f.home, f.row.id, {
      version: 2,
      record: { ...editable, deviceJourney: before },
    }),
  );
  await assert.rejects(() =>
    f.service.create(f.user, f.home, {
      requestKey: "00000000-0000-4000-a000-000000000002",
      record: {
        ...editable,
        devicePilotObservation: { synthetic: true, outcome: "repaired" },
      },
    }),
  );
});

test("visit append and retry preserve private device proof in storage without returning it", async () => {
  const f = ownerFixture();
  const visitService = require("../services/itemVisits")({
    items: { find: async () => f.row, permission: async () => {} },
    db: {
      transaction: async (callback) => callback({ LOCK: { UPDATE: "update" } }),
    },
    Task: {},
    TaskEvent: {},
    Evidence: {},
  });
  f.row.update = async (changes) => Object.assign(f.row, changes);
  const event = {
    eventId: "00000000-0000-4000-a000-000000000001",
    visitId: "00000000-0000-4000-a000-000000000002",
    status: "completed",
    sourceKind: "owner_declaration",
    source: "Synthetic owner declaration",
    date: "2026-11-20",
    type: "care",
    description: "Unrelated item inspection",
    outcome: "Inspection recorded",
  };
  for (const response of [
    await visitService.append(f.user, f.home, f.row.id, { version: 1, event }),
    await visitService.append(f.user, f.home, f.row.id, { version: 1, event }),
  ]) {
    assert(!("deviceJourney" in response.record));
    assert(!("devicePilotObservation" in response.record));
  }
  assert(f.row.record.deviceJourney);
  assert(f.row.record.devicePilotObservation);
});
