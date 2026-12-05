"use strict";
// Opt-in integration rehearsal. Uses only an explicitly named disposable schema.
// DB_HOST=127.0.0.1 DB_PORT=... DB_NAME=kan56_... DB_USER=... DB_PASSWORD=... node scripts/verify-concern-http.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { randomUUID, randomBytes } = require("node:crypto");
if (
  process.env.DB_HOST !== "127.0.0.1" ||
  !/^kan56_[a-z0-9_]+$/.test(process.env.DB_NAME || "") ||
  !process.env.DB_PORT ||
  !process.env.DB_USER
)
  throw Error("Explicit isolated localhost kan56_* schema required");
const root = path.resolve(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kan56-http-"));
const secret = randomBytes(48).toString("hex");
Object.assign(process.env, {
  APP_ENV: "test",
  NODE_ENV: "development",
  JWT_SECRET: secret,
  PORT: "0",
  LISTEN_HOST: "127.0.0.1",
  FRONTEND_URL: "http://127.0.0.1",
  SERVER_BASE_URL: "http://127.0.0.1",
  APP_NAME: "HomeTruth",
  SENDGRID_API_KEY: "SG.disabled",
  OPENAI_API_KEY: "disabled",
  SERPAPI_KEY: "disabled",
  AGENCY_REF: "isolated",
  CLIENT_ID: "isolated",
  CLIENT_SECRET: "disabled",
  SSL: "false",
  AUTO_SYNC_DB: "false",
  QDRANT_URL: "http://127.0.0.1:1",
  HT_CONTROL_CENTRE_FOLLOWUPS_ENABLED: "true",
  HT_QUOTE_SIMULATOR_ENABLED: "true",
});
// Deterministic ASCII fixture containing selectable text, no external PDF service.
function pdf(file, text) {
  const stream = `BT /F1 11 Tf 40 760 Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n",
    offsets = [0];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const start = Buffer.byteLength(out);
  out +=
    `xref\n0 6\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  fs.writeFileSync(file, out);
}
let child, db, log;
(async () => {
  const reserve = net.createServer();
  await new Promise((r) => reserve.listen(0, "127.0.0.1", r));
  const port = reserve.address().port;
  await new Promise((r) => reserve.close(r));
  process.env.PORT = String(port);
  db = require("../config/database");
  const models = require("../models");
  const survey = require("../services/surveyPassageService");
  const jwt = require("jsonwebtoken");
  const user = await models.User.create({
    first_name: "Isolated",
    last_name: "Concern",
    email: `kan56-${randomUUID()}@example.invalid`,
    password: "disabled",
    role: "user",
    is_verified: true,
  });
  const other = await models.User.create({
    first_name: "Other",
    last_name: "Owner",
    email: `kan56-${randomUUID()}@example.invalid`,
    password: "disabled",
    role: "user",
    is_verified: true,
  });
  const home = await models.Property.create({
    property_type: "house",
    lifecycle_status: "active",
    source_type: "import",
    source_ref: `kan56-http-${randomUUID()}`,
    created_by_user_id: user.id,
  });
  for (const owner of [user, other])
    await models.PropertyPerson.create({
      property_id: home.id,
      user_id: owner.id,
      relationship_type: "owner",
      relationship_status: "active",
      permission_level: "manage",
      is_primary: owner === user,
      source_type: "system",
    });
  async function source(name, text, date) {
    const file = path.join(tmp, `${name}.pdf`);
    pdf(file, text);
    const doc = await models.UserDocument.create({
      user_id: user.id,
      name: `${name}.pdf`,
      status: "ready",
      file_path: file,
      file_type: ".pdf",
      file_size: fs.statSync(file).size,
      text_content: text,
      chunks_count: 0,
    });
    const link = await models.PropertyDocument.create({
      property_id: home.id,
      user_document_id: doc.id,
      linked_by_user_id: user.id,
      relevance: "evidence",
    });
    const page = await survey.getPage(user.id, doc.id, 1);
    const locator = { start: 0, end: page.text.length, digest: page.digest };
    const evidence = await models.EvidenceSource.create({
      property_id: home.id,
      property_document_id: link.id,
      user_document_id: doc.id,
      source_type: "user_document",
      source_name: name,
      source_date: date,
      page_number: 1,
      locator,
      excerpt: page.text,
    });
    return {
      doc,
      link,
      evidence,
      selection: { documentId: doc.id, propertyDocumentId: link.id, pageNumber: 1, ...locator },
      passage: {
        sourceId: evidence.id,
        version: `sha256:${page.digest}`,
        digest: page.digest,
        page: 1,
        start: 0,
        end: page.text.length,
      },
    };
  }
  const observation = await source(
    "survey",
    "Survey: staining below rear gutter joint; arrange local inspection.",
    "2026-12-01",
  );
  const invoice = await source(
    "invoice",
    "Invoice: contractor recorded resealing rear gutter joint on 2 December 2026.",
    "2026-12-03",
  );
  const inspection = await source(
    "inspection",
    "Inspection 4 December 2026: rear gutter joint dry. Local area only; concealed timbers not inspected.",
    "2026-12-04",
  );
  let spawnError;
  log = fs.openSync(path.join(tmp, "api.log"), "w");
  child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: process.env,
    stdio: ["ignore", log, log],
  });
  child.once("error", (error) => {
    spawnError = error;
  });
  const base = `http://127.0.0.1:${port}/api/property-records/${home.id}`,
    token = jwt.sign({ id: user.id }, secret),
    otherToken = jwt.sign({ id: other.id }, secret);
  async function call(route, method = "GET", body, auth = token) {
    const response = await fetch(base + route, {
      method,
      headers: { "Content-Type": "application/json", ...(auth ? { authorization: auth } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }
  for (let n = 0; ; n++) {
    try {
      await call("/concerns/missing/account");
      break;
    } catch (error) {
      if (n >= 100 || spawnError || child.exitCode !== null || child.signalCode !== null)
        throw Error(`API failed to start; see ${tmp}/api.log`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  function review(src, kind, key, extras = {}) {
    return {
      passage: src.passage,
      kind,
      assertion:
        kind === "observation"
          ? "Staining was observed."
          : kind === "recorded_work"
            ? "Invoice records local resealing."
            : "Local joint dry on inspection.",
      basis: "Explicit passage reviewed.",
      decision: "confirmed",
      eventDate: null,
      author: { status: "unknown" },
      expectedRevision: 0,
      idempotencyKey: key,
      ...extras,
    };
  }
  assert.equal((await call("/concerns", "POST", { title: "No auth" }, null)).status, 401);
  const task = await call("/tasks", "POST", {
    title: "Arrange inspection",
    requestId: randomUUID(),
    passage: observation.selection,
  });
  assert.equal(task.status, 201, JSON.stringify(task.body));
  const taskRow = await models.PropertyTask.findByPk(task.body.data.id);
  observation.passage.sourceId = taskRow.source_id;
  const anchor = review(observation, "observation", randomUUID(), {
    title: "Rear gutter staining",
  });
  const parallel = await Promise.all([
    call("/concerns", "POST", anchor),
    call("/concerns", "POST", anchor),
  ]);
  parallel.forEach((r) => assert.equal(r.status, 200, JSON.stringify(r.body)));
  const receipt = parallel[0].body.data,
    cid = receipt.concernId,
    route = `/concerns/${cid}/associations`,
    account = `/concerns/${cid}/account`;
  assert.equal(parallel[1].body.data.concernId, cid);
  assert.deepEqual(parallel.map((r) => r.body.data.replayed).sort(), [false, true]);
  assert.equal((await call(account, "GET", null, otherToken)).status, 404);
  assert.equal(
    (await call(route, "POST", review(observation, "observation", randomUUID()), otherToken))
      .status,
    404,
  );
  const quoteRoute = `/tasks/${task.body.data.id}/quote-request`;
  assert.equal(
    (
      await call(quoteRoute, "PUT", {
        recipientName: "Synthetic contractor",
        recipientEmail: "contractor@example.invalid",
        scope: "Inspect rear gutter joint",
      })
    ).status,
    200,
  );
  assert.equal((await call(quoteRoute + "/approve", "POST", { revision: 1 })).status, 200);
  const dispatch = await call(quoteRoute + "/dispatch", "POST", {
    revision: 1,
    requestId: randomUUID(),
    outcome: "sent",
  });
  assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
  assert.equal((await call(quoteRoute + "/reply", "POST", { revision: 1 })).status, 200);
  const beforeLink = await call(account);
  assert.deepEqual(
    beforeLink.body.data.assertions.map((a) => a.kind),
    ["observation"],
  );
  assert.equal(
    beforeLink.body.data.assertions[0].workflow[0].quoteRequests[0].proposal.synthetic,
    true,
  );
  const workBody = review(invoice, "recorded_work", randomUUID(), { eventDate: "2026-12-02" }),
    work = await call(route, "POST", workBody);
  assert.equal(work.status, 200, JSON.stringify(work.body));
  const inspectBody = review(inspection, "inspection_observation", randomUUID(), {
    eventDate: "2026-12-04",
    testedScope: "Rear gutter joint only",
    limits: "Concealed timbers not inspected",
  });
  assert.equal((await call(route, "POST", inspectBody)).status, 200);
  let read = await call(account);
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.headers.get("cache-control"), "private, no-store");
  assert.equal(read.body.data.assertions.length, 3);
  const obs = read.body.data.assertions.find((a) => a.kind === "observation");
  assert.equal(obs.workflow[0].taskId, task.body.data.id);
  assert.equal(obs.workflow[0].quoteRequests[0].dispatches.length, 1);
  assert.ok(obs.workflow[0].quoteRequests[0].proposal);
  const wr = read.body.data.assertions.find((a) => a.kind === "recorded_work");
  assert.equal(wr.eventDate, "2026-12-02");
  assert.equal(wr.sourceDate, "2026-12-03");
  assert.equal(wr.author.status, "unknown");
  assert.equal((await call(route, "POST", workBody)).body.data.replayed, true);
  const correction = {
    ...workBody,
    associationId: work.body.data.associationId,
    expectedRevision: 1,
    idempotencyKey: randomUUID(),
    correctionReason: "Narrow claim to local work",
    assertion: "Invoice records local resealing only.",
  };
  const corrections = await Promise.all([
    call(route, "POST", correction),
    call(route, "POST", { ...correction, idempotencyKey: randomUUID() }),
  ]);
  assert.deepEqual(corrections.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await call(route, "POST", workBody)).status, 409);
  assert.equal(
    (
      await call(route, "POST", {
        ...correction,
        expectedRevision: 2,
        idempotencyKey: randomUUID(),
        decision: "disputed",
        correctionReason: "Work evidence disputed",
      })
    ).status,
    200,
  );
  read = await call(account);
  assert.equal(read.body.data.assertions.find((a) => a.kind === "recorded_work").disputed, true);
  await observation.link.update({ is_active: false });
  await invoice.doc.update({ is_active: false });
  read = await call(account);
  assert.equal(read.status, 200);
  assert.deepEqual(
    read.body.data.assertions.map((a) => a.kind),
    ["inspection_observation"],
  );
  assert.equal(read.body.data.assertions[0].testedScope, inspectBody.testedScope);
  assert.ok(!JSON.stringify(read.body).includes("Staining was observed"));
  assert.equal((await call("/concerns", "POST", anchor)).status, 404);
  assert.equal((await call(route, "POST", workBody)).status, 404);
  await db.transaction(async (transaction) => {
    const relationship = await models.PropertyPerson.findOne({
      where: { property_id: home.id, user_id: user.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    await relationship.update({ relationship_status: "ended" }, { transaction });
  });
  assert.equal((await call(account)).status, 404);
  console.log(
    JSON.stringify({
      passed: true,
      propertyId: home.id,
      concernId: cid,
      checks: [
        "authenticated product routes",
        "actual PDF.js survey/invoice/independent inspection",
        "parallel idempotency",
        "actual task/approved dispatch/quotation",
        "second owner private-source denial",
        "correction conflict and superseded retry",
        "dispute",
        "withdrawal retains independently readable inspection",
        "relationship termination",
      ],
      log: path.join(tmp, "api.log"),
    }),
  );
})()
  .catch((error) => {
    console.error(error.stack);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => {
        child.once("exit", resolve);
        child.once("error", resolve);
        child.kill("SIGTERM");
      });
    }
    if (log !== undefined) fs.closeSync(log);
    if (db) await db.close();
  });
