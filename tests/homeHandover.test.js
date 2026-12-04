"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
function fixture() {
  const or = Symbol("or");
  const rows = {
    PropertyPerson: [1, 2, 3, 4].map((user_id) => ({
      id: user_id,
      user_id,
      property_id: 10,
      access_revision: 1,
      relationship_type: user_id === 3 ? "buyer" : "owner",
      relationship_status: "active",
      permission_level: "manage",
    })),
    PropertyFact: [],
    EvidenceSource: [
      { id: 1, property_id: 10, property_document_id: 1, user_document_id: 1 },
    ],
    PropertyDocument: [
      { id: 1, property_id: 10, user_document_id: 1, is_active: true },
    ],
    UserDocument: [
      {
        id: 1,
        user_id: 1,
        is_active: true,
        file_path: "/private/tmp/private.pdf",
        name: "Private invoice",
        updatedAt: "2026-01-01",
      },
    ],
    User: [1, 2, 3, 4].map((id) => ({ id, first_name: "Person" + id })),
    PropertyAddress: [],
    Field: [],
    Approval: [],
    Offer: [],
    OfferField: [],
    Plan: [],
    Operation: [],
    Authority: [],
  };
  const match = (r, w = {}) =>
    Reflect.ownKeys(w).every((k) =>
      k === or
        ? w[k].some((c) => match(r, c))
        : Array.isArray(w[k])
          ? w[k].includes(r[k])
          : r[k] === w[k],
    );
  const instance = (name, data) => ({
    ...data,
    async update(changes) {
      Object.assign(this, changes);
      return this;
    },
    get() {
      const result = { ...this };
      delete result.update;
      delete result.get;
      return result;
    },
  });
  const models = Object.fromEntries(
    Object.keys(rows).map((name) => [
      name,
      {
        async findOne({ where = {} }) {
          return rows[name].find((r) => match(r, where)) || null;
        },
        async findAll({ where = {} } = {}) {
          return rows[name].filter((r) => match(r, where));
        },
        async findByPk(id) {
          return rows[name].find((r) => r.id === id) || null;
        },
        async create(data) {
          const value = instance(name, {
            id: rows[name].length + 1,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          });
          rows[name].push(value);
          return value;
        },
        async update(data, { where }) {
          for (const r of rows[name].filter((r) => match(r, where)))
            Object.assign(r, data);
        },
        async findOrCreate({ where, defaults }) {
          const old = rows[name].find((r) => match(r, where));
          return old
            ? [old, false]
            : [await this.create({ ...where, ...defaults }), true];
        },
      },
    ]),
  );
  const module = { exports: {} };
  vm.runInNewContext(
    `(function(require,module,exports){${fs.readFileSync(path.join(__dirname, "../services/homeHandoverService.js"), "utf8")}\n})`,
    { console, Date, Number, Map, Set },
  )(
    (name) =>
      name === "node:crypto"
        ? crypto
        : name === "sequelize"
          ? { Op: { or } }
          : name === "../models" || name === "../models/homeHandover"
            ? models
            : name === "../config/database"
              ? {
                  transaction: async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } }),
                }
              : name === "./propertyReadPermission"
                ? require("../services/propertyReadPermission")
                : require(name),
    module,
    module.exports,
  );
  const service = module.exports;
  const authorize = () =>
    service.authorize(1, 10, {
      idempotencyKey: "authority",
      purpose: "home_handover",
      scope: "own_attestation",
      acknowledge: true,
    });
  const record = (extra = {}) =>
    service.record(1, 10, {
      idempotencyKey: "record",
      work: "Gutter repair completed",
      care: "Keep gutters clear",
      cost: { amount: 360, currency: "GBP" },
      evidenceSourceId: 1,
      document: true,
      ...extra,
    });
  async function offer(ids) {
    const input = {
      recipientUserId: 3,
      purpose: "home_handover",
      fieldRevisionIds: ids,
    };
    const preview = await service.preview(1, 10, input);
    return service.offer(1, 10, {
      ...input,
      idempotencyKey: "offer-" + ids.join("-"),
      previewToken: preview.previewToken,
    });
  }
  return { rows, models, service, authorize, record, offer };
}
test("work-only recipient read never contains the withheld cost, invoice, plan or co-owner position", async () => {
  const f = fixture();
  await f.authorize();
  const statement = await f.record();
  await f.service.savePlan(1, 10, {
    idempotencyKey: "plan",
    text: "Private £3000 garden plan",
  });
  const offer = await f.offer(
    statement.fields
      .filter((x) => ["work", "care"].includes(x.kind))
      .map((x) => x.id),
  );
  await assert.rejects(f.service.read(3, 10, offer.id), { statusCode: 404 });
  await assert.rejects(
    f.service.accept(4, 10, offer.id, { idempotencyKey: "wrong" }),
    { statusCode: 404 },
  );
  await f.service.accept(3, 10, offer.id, { idempotencyKey: "accept" });
  const read = await f.service.read(3, 10, offer.id);
  assert.equal(read.fields.length, 2);
  assert.doesNotMatch(JSON.stringify(read), /360|invoice|3000|private.pdf/i);
  assert.equal((await f.service.workspace(3, 10)).plans.length, 0);
  assert.equal((await f.service.currentRecordFields(2, 10)).length, 2);
  assert.equal((await f.service.currentRecordFields(3, 10)).length, 0);
});
test("explicit cost has attribution; file rights are independent and withdrawn source stays unavailable", async () => {
  const f = fixture();
  await f.authorize();
  const record = await f.record();
  const cost = record.fields.find((x) => x.kind === "cost");
  const offer = await f.offer([cost.id]);
  await f.service.accept(3, 10, offer.id, { idempotencyKey: "accept" });
  const field = (await f.service.read(3, 10, offer.id)).fields[0];
  assert.equal(field.value.amount, 360);
  assert.equal(field.attributions[0].userId, 1);
  assert.equal(field.verification, "owner_reported");
  const documentField = record.fields.find((x) => x.kind === "document");
  await assert.rejects(f.offer([documentField.id]), { statusCode: 409 });
  await assert.rejects(
    f.service.releaseDocument(1, 10, documentField.id, {
      idempotencyKey: "unknown-source-authority",
      recipientUserId: 3,
      purpose: "home_handover",
      controller: false,
      onwardAuthority: true,
      thirdPartyReviewed: true,
    }),
    { statusCode: 409 },
  );
  await f.service.releaseDocument(1, 10, documentField.id, {
    idempotencyKey: "source-release",
    recipientUserId: 3,
    purpose: "home_handover",
    controller: true,
    onwardAuthority: true,
    thirdPartyReviewed: true,
  });
  const documentOffer = await f.offer([
    record.fields.find((x) => x.kind === "document").id,
  ]);
  await f.service.accept(3, 10, documentOffer.id, {
    idempotencyKey: "accept-doc",
  });
  f.rows.UserDocument[0].is_active = false;
  assert.equal(
    (await f.service.read(3, 10, documentOffer.id)).fields.length,
    0,
  );
  assert.equal((await f.service.read(3, 10, offer.id)).fields.length, 1);
});
test("joint representation requires other attributed actor exact recipient approval and current authority", async () => {
  const f = fixture();
  await f.authorize();
  const record = await f.record({
    attributionUserIds: [1, 2],
    cost: { amount: 30000, currency: "GBP" },
  });
  const cost = record.fields.find((x) => x.kind === "cost");
  await assert.rejects(f.offer([cost.id]), { statusCode: 409 });
  await f.service.approve(2, 10, cost.id, {
    idempotencyKey: "approve",
    recipientUserId: 3,
    purpose: "home_handover",
  });
  const offer = await f.offer([cost.id]);
  f.rows.PropertyPerson[1].access_revision++;
  await assert.rejects(
    f.service.accept(3, 10, offer.id, { idempotencyKey: "accept" }),
    { statusCode: 409 },
  );
});
test("accepted read survives sender departure but pending offer does not; recipient departure denies read", async () => {
  const f = fixture();
  await f.authorize();
  const record = await f.record();
  const accepted = await f.offer([record.fields[0].id]);
  await f.service.accept(3, 10, accepted.id, { idempotencyKey: "accept" });
  const pending = await f.offer([record.fields[1].id]);
  f.rows.PropertyPerson[0].relationship_status = "ended";
  f.rows.PropertyPerson[0].access_revision++;
  assert.equal((await f.service.read(3, 10, accepted.id)).fields.length, 1);
  await assert.rejects(
    f.service.accept(3, 10, pending.id, { idempotencyKey: "pending" }),
    { statusCode: 404 },
  );
  f.rows.PropertyPerson[2].relationship_status = "ended";
  await assert.rejects(f.service.read(3, 10, accepted.id), { statusCode: 404 });
});
test("record retries preserve one outcome, changed input conflicts and resource identity binds mutation retries", async () => {
  const f = fixture();
  await f.authorize();
  const record = await f.record();
  await f.record();
  assert.equal(f.rows.Field.length, 4);
  await assert.rejects(f.record({ work: "Changed work" }), { statusCode: 409 });
  const offer = await f.offer([record.fields[0].id]);
  const other = await f.offer([record.fields[1].id]);
  await f.service.accept(3, 10, offer.id, { idempotencyKey: "same" });
  await assert.rejects(
    f.service.accept(3, 10, other.id, { idempotencyKey: "same" }),
    { statusCode: 409 },
  );
});
test("correction suppresses disclosed old revision and requires newly approved replacement; withdrawal removes next read", async () => {
  const f = fixture();
  await f.authorize();
  const record = await f.record();
  const offer = await f.offer([record.fields[0].id]);
  await f.service.accept(3, 10, offer.id, { idempotencyKey: "accept" });
  const correction = await f.service.correct(1, 10, record.fields[0].id, {
    idempotencyKey: "correct",
    expectedRevision: 1,
    value: "Corrected repair statement",
  });
  assert.equal(correction.field.revision, 2);
  assert.equal((await f.service.read(3, 10, offer.id)).fields.length, 0);
  await assert.rejects(
    f.service.correct(1, 10, record.fields[0].id, {
      idempotencyKey: "stale",
      expectedRevision: 1,
      value: "Other correction",
    }),
    { statusCode: 404 },
  );
  await f.service.withdraw(1, 10, offer.id, { idempotencyKey: "withdraw" });
  assert.equal((await f.service.read(3, 10, offer.id)).status, "withdrawn");
});
test("generic co-owner management is insufficient onward authority and exact reviewed preview is required", async () => {
  const f = fixture();
  const record = await f.record();
  await assert.rejects(f.offer([record.fields[0].id]), { statusCode: 403 });
  await f.authorize();
  await assert.rejects(
    f.service.offer(1, 10, {
      idempotencyKey: "bad-preview",
      recipientUserId: 3,
      purpose: "home_handover",
      fieldRevisionIds: [record.fields[0].id],
      previewToken: "stale",
    }),
    { statusCode: 409 },
  );
});
