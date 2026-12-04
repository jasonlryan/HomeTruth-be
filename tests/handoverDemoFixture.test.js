"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  seedHandover,
  fixture,
} = require("../scripts/investor-demo/handover-demo");
function harness(existingReceipt = false) {
  const state = {
    users: [],
    relationships: [],
    links: [],
    evidence: [],
    documents: existingReceipt
      ? [
          {
            id: 5,
            is_active: 1,
            ai_analysis: JSON.stringify({
              transaction: {
                reference: "AW-018-P",
                amount_minor: 36000,
                currency: "GBP",
                paid_on: "2026-05-26",
                invoice_document_id: 3,
              },
            }),
          },
        ]
      : [],
    operations: new Map(),
    calls: [],
    next: 1002,
  };
  const db = {
    async query(sql, args = []) {
      if (sql.includes("email='maya.demo")) return [[{ id: 1001 }]];
      if (sql.includes("FROM properties")) return [[{ id: 1001 }]];
      if (sql.includes("relationship_type='owner'")) return [[{ id: 1 }]];
      if (sql.startsWith("SELECT id FROM users"))
        return [state.users.filter((x) => x.email === args[0])];
      if (sql.startsWith("INSERT INTO users")) {
        const user = { id: state.next++, email: args[2] };
        state.users.push(user);
        return [{ insertId: user.id }];
      }
      if (sql.startsWith("SELECT id FROM property_people"))
        return [state.relationships.filter((x) => x.user === args[1])];
      if (sql.startsWith("INSERT INTO property_people")) {
        state.relationships.push({
          id: state.relationships.length + 2,
          user: args[1],
          role: args[2],
        });
        return [{}];
      }
      if (sql.startsWith("SELECT id,ai_analysis")) return [state.documents];
      if (sql.includes("name='repair-invoice.pdf'")) return [[{ id: 3 }]];
      if (sql.startsWith("INSERT INTO userDocuments")) {
        state.documents.push({ id: 5, is_active: 1, ai_analysis: args.at(-1) });
        return [{ insertId: 5 }];
      }
      if (sql.startsWith("SELECT id,is_active FROM property_documents"))
        return [state.links];
      if (sql.startsWith("INSERT INTO property_documents")) {
        state.links.push({ id: 6, is_active: 1 });
        return [{}];
      }
      if (sql.startsWith("SELECT id FROM evidence_sources"))
        return [state.evidence];
      assert.fail("Unexpected fixture SQL: " + sql);
    },
  };
  const save = (method, payload) => {
    state.calls.push({ method, payload });
    const key = method + payload.idempotencyKey;
    if (state.operations.has(key)) {
      assert.deepEqual(state.operations.get(key).payload, payload);
      return state.operations.get(key).result;
    }
    const result = {
      id: state.operations.size + 20,
      fields: ["work", "care", "cost", "document"]
        .filter((kind) => payload[kind] !== undefined)
        .map((kind, i) => ({
          id: state.operations.size * 4 + i + 1,
          kind,
          value: payload[kind],
        })),
    };
    state.operations.set(key, { payload, result });
    return result;
  };
  const service = Object.fromEntries(
    ["authorize", "record", "savePlan"].map((method) => [
      method,
      async (u, p, payload) => save(method, payload),
    ]),
  );
  service.approve = async (u, p, id, payload) =>
    save("approve", { ...payload, fieldId: id });
  service.offer = () =>
    assert.fail("Fixture must not share anything on the owner’s behalf");
  const facts = {
    async createEvidenceSource(u, p, payload) {
      assert.equal(payload.userDocumentId, 5);
      const row = { id: 7 };
      state.evidence.push(row);
      return row;
    },
  };
  return {
    state,
    db,
    service,
    facts,
    bcrypt: { hash: async () => "locked-synthetic-account" },
  };
}
test("fresh fixture can be repeated additively without duplicate people, receipt, evidence or statements", async () => {
  const f = harness();
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), "kan55-fixture-"));
  try {
    const args = { ...f, storage };
    const first = await seedHandover(args),
      second = await seedHandover(args);
    assert.deepEqual(second, first);
    assert.equal(f.state.users.length, 2);
    assert.equal(f.state.relationships.length, 2);
    assert.equal(f.state.documents.length, 1);
    assert.equal(f.state.evidence.length, 1);
    assert.equal(f.state.links.length, 1);
    assert.equal(f.state.operations.size, 6);
    assert((await fs.stat(path.join(storage, fixture.receiptName))).size > 100);
  } finally {
    await fs.rm(storage, { recursive: true, force: true });
  }
});
test("old populated fixture reuses private receipt metadata and keeps price/document unoffered", async () => {
  const f = harness(true);
  await seedHandover({ ...f, storage: "/unused-existing-receipt" });
  const records = f.state.calls
    .filter((x) => x.method === "record")
    .map((x) => x.payload);
  assert.equal(records[0].cost.amount, 360);
  assert.equal(records[1].cost.amount, 30000);
  assert.equal(records[0].document, true);
  assert.deepEqual(records[1].attributionUserIds, [1001, 1003]);
  for (const r of records)
    for (const field of ["work", "care"])
      assert.doesNotMatch(r[field], /£|360|30,?000|receipt/i);
  assert.equal(f.state.calls.filter((x) => x.method === "approve").length, 2);
  assert.equal(f.state.documents.length, 1);
});
test("existing receipt with different transaction metadata is refused", async () => {
  const f = harness(true);
  f.state.documents[0].ai_analysis = JSON.stringify({
    transaction: {
      reference: "AW-018-P",
      amount_minor: 1,
      currency: "GBP",
      paid_on: "2026-05-26",
    },
  });
  await assert.rejects(
    seedHandover({ ...f, storage: "/unused-existing-receipt" }),
    /differs/,
  );
  assert.equal(f.state.operations.size, 0);
});

test("archived private receipt is never recreated or revived", async () => {
  const f = harness(true);
  f.state.documents[0].is_active = 0;
  await assert.rejects(
    seedHandover({ ...f, storage: "/unused-archived-receipt" }),
    /archived/,
  );
  assert.equal(f.state.documents.length, 1);
  assert.equal(f.state.documents[0].is_active, 0);
  assert.equal(f.state.operations.size, 0);
});

test("receipt from another invoice is not reused", async () => {
  const f = harness(true);
  const metadata = JSON.parse(f.state.documents[0].ai_analysis);
  metadata.transaction.invoice_document_id = 99;
  f.state.documents[0].ai_analysis = JSON.stringify(metadata);
  await assert.rejects(
    seedHandover({ ...f, storage: "/unused-other-invoice" }),
    /differs/,
  );
  assert.equal(f.state.operations.size, 0);
});

test("deactivated receipt property link is never reactivated", async () => {
  const f = harness(true);
  f.state.links.push({ id: 6, is_active: 0 });
  await assert.rejects(
    seedHandover({ ...f, storage: "/unused-inactive-link" }),
    /deactivated/,
  );
  assert.deepEqual(f.state.links, [{ id: 6, is_active: 0 }]);
  assert.equal(f.state.operations.size, 0);
});


test('demo verifier supports baseline and requires the named receipt after handover seed', () => {
  const {canonicalMayaDocuments} = require('../scripts/investor-demo/verify');
  const baseline = ['survey.pdf','quote.pdf','repair-invoice.pdf','bosch-WAN28281GB.pdf'].map((name,index)=>({id:index+1,name,is_active:1}));
  assert.equal(canonicalMayaDocuments(baseline).length,4);
  assert.throws(()=>canonicalMayaDocuments(baseline,true),/canonical Maya document/);
  const receipt={id:5,name:fixture.receiptName,is_active:1,ai_analysis:{transaction:{reference:'AW-018-P',amount_minor:36000,currency:'GBP',paid_on:'2026-05-26',invoice_document_id:3}}};
  assert.equal(canonicalMayaDocuments([...baseline,receipt,{id:6,name:'Unrelated later upload',is_active:1}],true).length,5);
  assert.throws(()=>canonicalMayaDocuments([...baseline,receipt,{...receipt,id:7}],true),/canonical Maya document/);
});
