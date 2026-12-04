"use strict";

// Additive fixture: existing uploads, chats, owner relationships and receipts stay intact.
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const fixture = Object.freeze({
  buyerEmail: "incoming.demo@example.invalid",
  coownerEmail: "alex.garden.demo@example.invalid",
  receiptName: "AW-018-P-gutter-payment-receipt.pdf",
  work: "Rear gutter joint repaired and outlet cleared on 21 May 2026. Contractor water-test: no leak observed at the joint during the test (invoice AW-018-I dated 22 May 2026).",
  care: "Keep the rear gutter outlet clear and arrange a check if the joint leaks again.",
  gardenWork: "Planted the garden hedge and completed garden drainage work.",
  gardenCare:
    "Water the hedge during dry spells and trim after the nesting season.",
  privatePlan:
    "Remember my garden plan: compare shade-tolerant plants and obtain a boiler quote before committing to further work.",
});
const json = (value) => (typeof value === "string" ? JSON.parse(value) : value);

async function seedHandover({
  db,
  service,
  facts,
  bcrypt,
  storage,
  buyerPassword,
}) {
  const [[maya]] = await db.query(
    "SELECT id FROM users WHERE email='maya.demo@example.invalid'",
  );
  if (!maya) throw Error("Seed Maya’s base demo first");
  const [[home]] = await db.query(
    "SELECT id FROM properties WHERE source_ref='maya-demo:home'",
  );
  if (!home) throw Error("Maya’s synthetic home is missing");
  const [[owner]] = await db.query(
    "SELECT id FROM property_people WHERE property_id=? AND user_id=? AND relationship_type='owner' AND relationship_status='active'",
    [home.id, maya.id],
  );
  if (!owner) throw Error("Maya must retain her current owner authority");
  const locked = await bcrypt.hash(crypto.randomBytes(48).toString("hex"), 10);
  async function person(email, first, last, relationship, password) {
    let [[user]] = await db.query("SELECT id FROM users WHERE email=?", [
      email,
    ]);
    if (!user) {
      const [created] = await db.query(
        "INSERT INTO users (first_name,last_name,email,password,role,is_verified) VALUES (?,?,?,?,'user',1)",
        [
          first,
          last,
          email,
          password ? await bcrypt.hash(password, 10) : locked,
        ],
      );
      user = { id: created.insertId };
    }
    const [[existing]] = await db.query(
      "SELECT id FROM property_people WHERE property_id=? AND user_id=?",
      [home.id, user.id],
    );
    if (!existing)
      await db.query(
        "INSERT INTO property_people (property_id,user_id,relationship_type,relationship_status,permission_level,source_type,source_ref,start_date) VALUES (?,?,?,'active',?,'system','kan55:synthetic-handover','2026-05-01')",
        [
          home.id,
          user.id,
          relationship,
          relationship === "buyer" ? "read" : "manage",
        ],
      );
    // An ended or changed relationship is never revived on a fixture retry.
    return user;
  }
  const buyer = await person(
    fixture.buyerEmail,
    "Incoming",
    "Owner",
    "buyer",
    buyerPassword,
  );
  const coowner = await person(fixture.coownerEmail, "Alex", "Garden", "owner");
  const [[invoice]] = await db.query(
    "SELECT id FROM userDocuments WHERE user_id=? AND name='repair-invoice.pdf' AND text_content LIKE '%AW-018-I%' AND is_active=1",
    [maya.id],
  );
  if (!invoice)
    throw Error("The synthetic repair invoice AW-018-I is required");
  let [[receipt]] = await db.query(
    "SELECT id,ai_analysis,is_active FROM userDocuments WHERE user_id=? AND name=?",
    [maya.id, fixture.receiptName],
  );
  if (receipt && !receipt.is_active)
    throw Error(
      "The existing receipt was archived; fixture retry cannot revive it",
    );
  if (!receipt) {
    await fs.mkdir(storage, { recursive: true, mode: 0o700 });
    const bytes = await fs.readFile(
      path.join(__dirname, "fixtures", fixture.receiptName),
    );
    const destination = path.join(storage, fixture.receiptName);
    await fs.writeFile(destination, bytes, { mode: 0o600 });
    const text = await fs.readFile(
      path.join(__dirname, "fixtures", "gutter-payment-receipt.txt"),
      "utf8",
    );
    const metadata = {
      demo_only: true,
      dataset_id: "maya-demo",
      transaction: {
        reference: "AW-018-P",
        amount_minor: 36000,
        currency: "GBP",
        paid_on: "2026-05-26",
        invoice_document_id: invoice.id,
      },
    };
    const [created] = await db.query(
      "INSERT INTO userDocuments (user_id,name,doc_type,category,status,date,file_path,file_type,file_size,text_content,chunks_count,ai_analysis) VALUES (?,?,'Payment receipt','financial','ready','2026-05-26',?,'.pdf',?,?,0,?)",
      [
        maya.id,
        fixture.receiptName,
        destination,
        bytes.length,
        text,
        JSON.stringify(metadata),
      ],
    );
    receipt = { id: created.insertId, ai_analysis: metadata };
  }
  const transaction = json(receipt.ai_analysis)?.transaction;
  if (
    transaction?.reference !== "AW-018-P" ||
    transaction.amount_minor !== 36000 ||
    transaction.currency !== "GBP" ||
    transaction.paid_on !== "2026-05-26" ||
    Number(transaction.invoice_document_id) !== invoice.id
  )
    throw Error(
      "Existing receipt transaction differs from the versioned synthetic fixture",
    );
  const [[link]] = await db.query(
    "SELECT id,is_active FROM property_documents WHERE property_id=? AND user_document_id=?",
    [home.id, receipt.id],
  );
  if (link && !link.is_active)
    throw Error(
      "The existing receipt link was deactivated; fixture retry cannot revive it",
    );
  if (!link)
    await db.query(
      "INSERT INTO property_documents (property_id,user_document_id,linked_by_user_id,relevance) VALUES (?,?,?,'evidence')",
      [home.id, receipt.id, maya.id],
    );
  let [[evidence]] = await db.query(
    "SELECT id FROM evidence_sources WHERE property_id=? AND user_document_id=? AND source_access='private_document' AND source_name='KAN-55 private payment receipt'",
    [home.id, receipt.id],
  );
  if (!evidence)
    evidence = await facts.createEvidenceSource(maya.id, home.id, {
      userDocumentId: receipt.id,
      sourceType: "user_document",
      sourceName: "KAN-55 private payment receipt",
    });
  await service.authorize(maya.id, home.id, {
    idempotencyKey: "kan55:maya:own-attestation:v1",
    purpose: "home_handover",
    scope: "own_attestation",
    acknowledge: true,
  });
  const repair = await service.record(maya.id, home.id, {
    idempotencyKey: "kan55:maya:gutter:v1",
    work: fixture.work,
    care: fixture.care,
    cost: {
      amount: transaction.amount_minor / 100,
      currency: transaction.currency,
    },
    evidenceSourceId: evidence.id,
    document: true,
  });
  const garden = await service.record(maya.id, home.id, {
    idempotencyKey: "kan55:maya:garden:v1",
    work: fixture.gardenWork,
    care: fixture.gardenCare,
    cost: { amount: 30000, currency: "GBP" },
    attributionUserIds: [maya.id, coowner.id],
  });
  await service.savePlan(maya.id, home.id, {
    idempotencyKey: "kan55:maya:private-plan:v1",
    text: fixture.privatePlan,
  });
  // Prepare joint work/care authority only. Amount and document remain unapproved/unoffered.
  for (const field of garden.fields.filter((field) =>
    ["work", "care"].includes(field.kind),
  ))
    await service.approve(coowner.id, home.id, field.id, {
      idempotencyKey: `kan55:alex:garden:${field.kind}:v1`,
      recipientUserId: buyer.id,
      purpose: "home_handover",
    });
  return {
    propertyId: home.id,
    mayaId: maya.id,
    buyerId: buyer.id,
    coownerId: coowner.id,
    receiptId: receipt.id,
    repairStatementId: repair.id,
    gardenStatementId: garden.id,
  };
}

async function main() {
  const { assertDemoTarget } = require("./target");
  assertDemoTarget(process.env);
  if (!path.isAbsolute(process.env.DEMO_STORAGE || ""))
    throw Error("Expected absolute private demo storage");
  // Supply only local disabled service credentials; this script performs no AI or messaging calls.
  const defaults = {
    NODE_ENV: "test",
    APP_ENV: "test",
    AUTO_SYNC_DB: "false",
    PORT: "8360",
    JWT_SECRET: "synthetic-handover-only",
    SENDGRID_API_KEY: "SG.demo-disabled",
    OPENAI_API_KEY: "demo-disabled",
    FRONTEND_URL: "http://localhost:3014",
    APP_NAME: "HomeTruth",
    SERVER_BASE_URL: "http://127.0.0.1:8360",
    AGENCY_REF: "demo",
    CLIENT_ID: "demo",
    CLIENT_SECRET: "demo",
  };
  for (const [key, value] of Object.entries(defaults))
    if (!process.env[key]) process.env[key] = value;
  const db = await require("mysql2/promise").createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  let sequelize;
  try {
    const [[lock]] = await db.query(
      "SELECT GET_LOCK('kan55-additive-handover-fixture',10) acquired",
    );
    if (lock.acquired !== 1) throw Error("Another handover fixture is running");
    const [[migration]] = await db.query(
      "SELECT name FROM SequelizeMeta WHERE name='20261204120000-home-handover.js'",
    );
    if (!migration)
      throw Error("Apply the KAN-55 migration before adding the fixture");
    sequelize = require("../../config/database");
    const result = await seedHandover({
      db,
      service: require("../../services/homeHandoverService"),
      facts: require("../../services/propertyFactService"),
      bcrypt: require("bcryptjs"),
      storage: process.env.DEMO_STORAGE,
      buyerPassword: process.env.BUYER_PASSWORD,
    });
    console.log(
      JSON.stringify({
        ...result,
        privatePlan: true,
        offered: false,
        costShared: false,
        documentsShared: false,
      }),
    );
  } finally {
    if (sequelize) await sequelize.close();
    await db.end();
  }
}
module.exports = { fixture, seedHandover };
if (require.main === module)
  main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
  });
