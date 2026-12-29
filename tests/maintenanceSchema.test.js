"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Sequelize = require("sequelize");
const schema = require("../schema/maintenance-v1");
const migration = require("../migrations/20261229090000-maintenance-and-works");
const define = require("../models/maintenance");
const { tables } = schema(Sequelize);
test("each maintenance record has a scoped actor and a deduplication key", async () => {
  assert.equal(Object.keys(tables).length, 14);
  for (const t of Object.values(tables)) {
    assert.deepEqual(t.refs[0], [
      ["property_id", "actor_user_id", "relationship_id"],
      "property_people",
      ["property_id", "user_id", "id"],
    ]);
    assert(
      t.indexes.some(
        (i) =>
          i.unique &&
          i.fields.join() === "property_id,actor_user_id,request_key",
      ),
    );
  }
  await assert.rejects(migration.down(), /Forward-only/);
});
test(
  "isolated SQL constraints reject cross-home references and inconsistent commitments",
  { skip: process.env.KAN62_MYSQL_TEST !== "yes" },
  async () => {
    const db = new Sequelize(
      "kan62_upgrade",
      "kan62",
      process.env.DB_PASSWORD,
      { host: "127.0.0.1", port: 3462, dialect: "mysql", logging: false },
    );
    try {
      const m = define(db);
      const transaction = await db.transaction();
      try {
        let i = 0;
        const put = (name, fields) =>
          m[name].create(
            {
              property_id: 1,
              actor_user_id: 1,
              relationship_id: 1,
              request_key: "run-" + ++i,
              recorded_at: new Date(),
              ...fields,
            },
            { transaction },
          );
        const rejects = (promise, errno) =>
          assert.rejects(promise, (e) => e.original?.errno === errno);
        await rejects(
          put("provider_contacts", {
            name: "Alder",
            contact_method: {},
            property_id: 2,
          }),
          1452,
        );
        await rejects(
          put("quote_request_revisions", {
            property_id: 2,
            relationship_id: 2,
            quote_request_id: 1,
            revision: 1,
            recipient_snapshot: {},
            scope: "repair",
            private_source: {},
            outbound_payload: {},
          }),
          1452,
        );
        const request = {
          quote_request_id: 1,
          revision: 1,
          recipient_snapshot: {},
          scope: "repair",
          private_source: {},
          outbound_payload: {},
        };
        await put("quote_request_revisions", request);
        await rejects(put("quote_request_revisions", request), 1062);
        const offer = {
          quote_request_id: 1,
          request_revision: 1,
          dispatch_id: 1,
          version: 1,
          provider_snapshot: {},
          origin: "synthetic",
          amount: "360.00",
          currency: "GBP",
          scope: "repair",
        };
        const v = await put("quotation_versions", offer);
        const v2 = await put("quotation_versions", {
          ...offer,
          version: 2,
          supersedes_id: v.id,
        });
        const decide = (version, decision) =>
          put("quote_decisions", {
            quotation_version_id: version.id,
            decision,
            decided_at: new Date(),
            capacity: "owner",
            basis: "fixture",
          });
        const yes = await decide(v2, "accepted"),
          no = await decide(v, "declined");
        await db.query(
          "INSERT INTO property_concerns (id,property_id,title,created_by_user_id,created_at,updated_at) VALUES ('test-gutter',1,'Gutter',1,NOW(),NOW())",
          { transaction },
        );
        const order = {
          concern_id: "test-gutter",
          decision_id: yes.id,
          decision: "accepted",
          agreed_terms: {},
          provider_snapshot: {},
          amount: 360,
          currency: "GBP",
        };
        await rejects(
          put("work_orders", { ...order, decision_id: no.id }),
          1452,
        );
        const w = await put("work_orders", order);
        await rejects(put("work_orders", order), 1062);
        const visit = await put("work_visits", { work_order_id: w.id });
        await rejects(
          put("work_visit_events", {
            visit_id: visit.id,
            revision: 1,
            state: "confirmed",
            time_zone: "Europe/London",
            basis: "fixture",
          }),
          3819,
        );
        const fin = {
          work_order_id: w.id,
          amount: 360,
          currency: "GBP",
          revision: 1,
          provider_reference: "AW-I",
          source_basis: "fixture",
          status: "reported",
        };
        await rejects(
          put("work_invoices", { ...fin, status: "evidenced" }),
          3819,
        );
        const inv = await put("work_invoices", fin);
        const pay = await put("payment_records", {
          ...fin,
          provider_reference: "AW-P",
          kind: "payment",
        });
        const allocation = {
          work_order_id: w.id,
          invoice_id: inv.id,
          payment_id: pay.id,
          currency: "GBP",
          amount: 360,
        };
        await rejects(
          put("payment_allocations", { ...allocation, currency: "EUR" }),
          1452,
        );
        await rejects(
          put("payment_allocations", { ...allocation, amount: -1 }),
          3819,
        );
        await put("payment_allocations", allocation);
      } finally {
        await transaction.rollback();
      }
    } finally {
      await db.close();
    }
  },
);

test('Sequelize keeps separate column metadata for fields with identical SQL types', async () => {
  const db = new Sequelize('offline','offline','',{dialect:'mysql', logging:false});
  try {
    for (const [table,model] of Object.entries(define(db))) {
      for(const [column,attr] of Object.entries(model.rawAttributes)) {
        assert.equal(attr.field,column,table+'.'+column);
        assert.equal(attr.Model,model);
      }
    }
  } finally { await db.close(); }
});
