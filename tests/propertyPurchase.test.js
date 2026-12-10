const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  createPurchaseService,
  observation,
} = require("../services/propertyPurchaseService");
const ask = require("../services/askGaragePurchase");
function fixture() {
  const rows = {
    purchases: [],
    people: [
      {
        user_id: 7,
        property_id: 42,
        relationship_status: "active",
        permission_level: "manage",
      },
      {
        user_id: 8,
        property_id: 42,
        relationship_status: "active",
        permission_level: "manage",
      },
    ],
    documents: [
      {
        id: 9,
        user_id: 7,
        is_active: true,
        status: "ready",
        name: "Synthetic garage.pdf",
        text_content:
          "SYNTHETIC. Garage purchase. Buyer: Maya Demo. Title TEST-GARAGE-02. Fictional completion.",
      },
    ],
    links: [],
    sources: [],
    properties: [{ id: 42 }],
  };
  const model = (name) => ({
    findOne: async ({ where }) =>
      rows[name].find((row) =>
        Object.entries(where).every(([key, value]) => row[key] === value),
      ) || null,
    findAll: async ({ where }) =>
      rows[name].filter((row) =>
        Object.entries(where).every(([key, value]) => row[key] === value),
      ),
    create: async (values) => {
      const row = {
        id: rows[name].length + 1,
        ...values,
        update: async function (value) {
          Object.assign(this, value);
          return this;
        },
      };
      rows[name].push(row);
      return row;
    },
  });
  let queue = Promise.resolve();
  const db = {
    transaction: (fn) => {
      const promise = queue.then(() => fn({ LOCK: { UPDATE: "UPDATE" } }));
      queue = promise.catch(() => {});
      return promise;
    },
  };
  const service = createPurchaseService({
    Purchase: model("purchases"),
    Property: model("properties"),
    Person: model("people"),
    Document: model("documents"),
    PropertyDocument: model("links"),
    Evidence: model("sources"),
    db,
  });
  return {
    rows,
    service,
    create: () =>
      service.create(7, 42, {
        idempotencyKey: crypto.randomUUID(),
        label: "Rear garage G1",
        buyerName: "Maya Demo",
        purchasedOn: "2026-12-10",
      }),
  };
}
test("purchase report persists separately from optional title and documents; retry is idempotent", async () => {
  const { rows, service } = fixture();
  const request = {
    idempotencyKey: crypto.randomUUID(),
    label: "Rear garage G1",
  };
  const [a, b] = await Promise.all([
    service.create(7, 42, request),
    service.create(7, 42, request),
  ]);
  assert.equal(a.id, b.id);
  assert.equal(rows.purchases.length, 1);
  assert.equal(a.evidence.status, "missing");
  assert.equal(a.titleMetadata.titleNumber, null);
  assert.equal(a.reportedPurchase.status, "reported");
  await assert.rejects(
    service.create(7, 42, { ...request, label: "Another garage" }),
    (e) => e.statusCode === 409,
  );
  assert.equal(rows.sources.length, 0);
});
test("late metadata and owned actual Vault source are distinct; stale identical retry does not duplicate", async () => {
  const f = fixture(),
    p = await f.create();
  const title = await f.service.patch(7, 42, p.id, {
    version: 1,
    titleNumber: "TEST-GARAGE-02",
  });
  assert.equal(title.evidence.status, "missing");
  const linked = await f.service.patch(7, 42, p.id, {
    version: 2,
    documentId: 9,
  });
  assert.equal(linked.evidence.status, "available");
  assert.equal(linked.evidence.documentId, 9);
  assert.ok(linked.evidence.titleMentioned);
  assert.ok(linked.evidence.reportedBuyerMentioned);
  assert.ok(f.rows.purchases[0].property_document_id);
  assert.ok(f.rows.purchases[0].evidence_source_id);
  const retry = await f.service.patch(7, 42, p.id, {
    version: 2,
    documentId: 9,
  });
  assert.equal(retry.version, 3);
  assert.equal(f.rows.sources.length, 1);
  await assert.rejects(
    f.service.patch(7, 42, p.id, { version: 1, titleNumber: "OTHER" }),
    (e) => e.statusCode === 409,
  );
});
test("processing upload is linked durably and becomes readable without a second attachment", async () => {
  const f = fixture(),
    p = await f.create();
  Object.assign(f.rows.documents[0], {
    status: "processing",
    text_content: null,
  });
  const linked = await f.service.patch(7, 42, p.id, {
    version: 1,
    documentId: 9,
  });
  assert.equal(linked.evidence.status, "processing");
  assert.equal(linked.evidence.documentId, 9);
  assert.equal(linked.evidence.excerpt, undefined);
  Object.assign(f.rows.documents[0], {
    status: "ready",
    text_content: "SYNTHETIC Garage document. Buyer: Maya Demo.",
  });
  assert.equal((await f.service.list(7, 42))[0].evidence.status, "available");
});
test("readers recheck source, document, property link and membership; reports survive source loss", async () => {
  const f = fixture(),
    p = await f.create();
  await f.service.patch(7, 42, p.id, { version: 1, documentId: 9 });
  for (const [record, key, value] of [
    [f.rows.documents[0], "is_active", false],
    [f.rows.links[0], "is_active", false],
    [f.rows.sources[0], "source_access", "unknown"],
  ]) {
    const before = record[key];
    record[key] = value;
    const r = (await f.service.list(7, 42))[0];
    assert.equal(r.evidence.status, "unavailable");
    assert.equal(r.evidence.excerpt, undefined);
    assert.equal(r.reportedPurchase.buyerName, "Maya Demo");
    record[key] = before;
  }
  f.rows.people[0].relationship_status = "revoked";
  await assert.rejects(f.service.list(7, 42), (e) => e.statusCode === 404);
});
test("read permission, other identities, other homes and other-home documents cannot mutate or disclose", async () => {
  const f = fixture(),
    p = await f.create();
  assert.deepEqual(await f.service.list(8, 42), []);
  await assert.rejects(
    f.service.patch(8, 42, p.id, { version: 1, titleNumber: "X" }),
    (e) => e.statusCode === 404,
  );
  await assert.rejects(f.service.list(7, 43), (e) => e.statusCode === 404);
  f.rows.documents[0].user_id = 8;
  await assert.rejects(
    f.service.patch(7, 42, p.id, { version: 1, documentId: 9 }),
    (e) => e.statusCode === 404,
  );
  f.rows.documents[0].user_id = 7;
  f.rows.links.push({
    id: 1,
    user_document_id: 9,
    property_id: 43,
    is_active: true,
  });
  await assert.rejects(
    f.service.patch(7, 42, p.id, { version: 1, documentId: 9 }),
    (e) => e.statusCode === 404,
  );
  f.rows.people[0].permission_level = "read";
  await assert.rejects(f.create(), (e) => e.statusCode === 403);
});
test("Ask recognises accepted ordinary questions, resolves purchase IDs and avoids unrelated garage advice", () => {
  for (const q of [
    "What do we have on record about my garage?",
    "What’s on record about my garage?",
    "Did I purchase the garage?",
    "purchase 2",
  ])
    assert.equal(ask.isPurchaseRequest(q), true, q);
  for (const q of [
    "How much should I buy a garage for?",
    "How do I repair my garage roof?",
    "Where is a garage sale?",
    "What is a garage purchase?",
  ])
    assert.equal(ask.isPurchaseRequest(q), false, q);
  const record = (id) => ({
    id,
    propertyId: 42,
    label: "Garage " + id,
    reportedPurchase: { buyerName: "Maya Demo" },
    titleMetadata: { titleNumber: "TEST-GARAGE-" + id },
    evidence: { status: "missing" },
  });
  const many = [record(1), record(2)];
  assert.equal(
    ask.render(many, "What is on record about my garage?", 42).status,
    "selection_required",
  );
  assert.equal(ask.render(many, "purchase 2", 42).purchaseId, 2);
});
test("source observations match complete quoted text, never infer buyer roles from names or negations", () => {
  const row = {
    title_number: "TEST-GARAGE-02",
    reported_buyer_name: "Maya Demo",
  };
  const wrong = observation(
    {
      id: 9,
      name: "doc",
      text_content: "Garage TEST-GARAGE-020 buyer Maya Demographic",
    },
    row,
  );
  assert.equal(wrong.titleMentioned, false);
  assert.equal(wrong.reportedBuyerMentioned, false);
  const mention = observation(
    {
      id: 9,
      name: "doc",
      text_content: "Garage TEST-GARAGE-02. Maya Demo is NOT the buyer.",
    },
    row,
  );
  assert.equal(mention.reportedBuyerMentioned, true);
  const r = ask.render(
    [
      {
        id: 1,
        propertyId: 42,
        label: "Garage",
        reportedPurchase: { buyerName: "Maya Demo" },
        titleMetadata: { titleNumber: row.title_number },
        evidence: mention,
      },
    ],
    "What is on record about my garage?",
    42,
  );
  assert.match(r.assistantReply, /NOT the buyer/);
  assert.doesNotMatch(r.assistantReply, /verified purchase|confirms.*buyer/);
  const far = observation(
    {
      id: 9,
      name: "doc",
      text_content: "Garage " + ".".repeat(1500) + " TEST-GARAGE-02 Maya Demo",
    },
    row,
  );
  assert.equal(far.titleMentioned, false);
  assert.equal(far.reportedBuyerMentioned, false);
});
test("explicit missing IDs and bare garage labels never select a different acquisition", () => {
  const row = (id, label, titleNumber) => ({
    id,
    label,
    reportedPurchase: {},
    titleMetadata: { titleNumber },
    evidence: { status: "missing" },
  });
  const one = [row(1, "Rear garage G1", "TEST-GARAGE-02")];
  assert.equal(ask.render(one, "purchase 99", 42).status, "missing");
  const many = [
    row(1, "Garage", "TEST-GARAGE-02"),
    row(2, "Garage extension", "TEST-GARAGE-020"),
  ];
  assert.equal(
    ask.render(many, "What is on record about my garage?", 42).status,
    "selection_required",
  );
  assert.equal(
    ask.render(
      many,
      "What is on record about garage title TEST-GARAGE-020?",
      42,
    ).purchaseId,
    2,
  );
});
test("client-supplied provenance or evidence claims are rejected and invalid dates cannot become reports", async () => {
  const f = fixture();
  for (const extra of [
    { verificationStatus: "evidence_verified" },
    { documentId: 9 },
    { purchasedOn: "2026-02-31" },
    { label: "x".repeat(181) },
  ])
    await assert.rejects(
      f.service.create(7, 42, {
        idempotencyKey: crypto.randomUUID(),
        label: "Garage",
        ...extra,
      }),
      (e) => e.statusCode === 400,
    );
});
