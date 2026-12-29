"use strict";
// Opt-in integration rehearsal. Uses only an explicitly named disposable schema.
// DB_HOST=127.0.0.1 DB_PORT=... DB_NAME=kan63_... DB_USER=... DB_PASSWORD=... node scripts/verify-repair-http.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { randomUUID, randomBytes } = require("node:crypto");
if (
  process.env.DB_HOST !== "127.0.0.1" ||
  !/^kan6[34]_[a-z0-9_]+$/.test(process.env.DB_NAME || "") ||
  !process.env.DB_PORT ||
  !process.env.DB_USER
)
  throw Error("Explicit isolated localhost kan63_* or kan64_* schema required");
const root = path.resolve(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kan63-http-"));
console.log(tmp);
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
    email: `kan63-${randomUUID()}@example.invalid`,
    password: "disabled",
    role: "user",
    is_verified: true,
  });
  const other = await models.User.create({
    first_name: "Other",
    last_name: "Owner",
    email: `kan63-${randomUUID()}@example.invalid`,
    password: "disabled",
    role: "user",
    is_verified: true,
  });
  const home = await models.Property.create({
    property_type: "house",
    lifecycle_status: "active",
    source_type: "import",
    source_ref: `kan63-http-${randomUUID()}`,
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
    fs.copyFileSync(
      path.join(root, "scripts/investor-demo/fixtures", name + ".pdf"),
      file,
    );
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
    const locator = {
      start: name === "survey" ? page.text.indexOf("From ground") : 0,
      end:
        name === "survey"
          ? page.text.indexOf("Inspection limit")
          : page.text.length,
      digest: page.digest,
    };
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
      selection: {
        documentId: doc.id,
        propertyDocumentId: link.id,
        pageNumber: 1,
        ...locator,
      },
      passage: {
        sourceId: evidence.id,
        version: `sha256:${page.digest}`,
        digest: page.digest,
        page: 1,
        start: locator.start,
        end: locator.end,
      },
    };
  }
  const reviewMode = process.env.DB_NAME.startsWith("kan64_");
  let observation, taskRow;
  const journeys = process.argv.includes("--journeys");
  const programme = journeys && await require("./journey-programme")(db);
  if(journeys)process.env.PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS=String(programme.programmeId);
  let spawnError;
  log = fs.openSync(path.join(tmp, "api.log"), "w");
  child = spawn(process.execPath, reviewMode ? ["-r","./scripts/review-fixture.cjs","server.js"] : ["server.js"], {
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
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { authorization: auth } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: await response.json(),
    };
  }
  for (let n = 0; ; n++) {
    try {
      await call("/concerns/missing/account");
      break;
    } catch (error) {
      if (
        n >= 100 ||
        spawnError ||
        child.exitCode !== null ||
        child.signalCode !== null
      )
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
  assert.equal(
    (await call("/concerns", "POST", { title: "No auth" }, null)).status,
    401,
  );
  if(journeys)return require("./rehearse-journeys")({db,models,home,user,other,port,token,otherToken,programme,sign:id=>jwt.sign({id},secret),call,source,review});
  if (reviewMode) {
    ({observation, taskRow} = await require("./rehearse-review")({port, token, otherToken, call, models, home, user, survey}));
  } else {
  observation = await source("survey", null, "2026-04-14");
  const task = await call("/tasks", "POST", {
    title: "Arrange inspection",
    requestId: randomUUID(),
    passage: observation.selection,
  });
  assert.equal(task.status, 201, JSON.stringify(task.body));
  taskRow = await models.PropertyTask.findByPk(task.body.data.id);
  observation.passage.sourceId = taskRow.source_id;
  }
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
  assert.deepEqual(parallel.map((r) => r.body.data.replayed).sort(), [
    false,
    true,
  ]);
  assert.equal((await call(account, "GET", null, otherToken)).status, 404);
  assert.equal(
    (
      await call(
        route,
        "POST",
        review(observation, "observation", randomUUID()),
        otherToken,
      )
    ).status,
    404,
  );
  const pathWorks = `/tasks/${taskRow.id}/works`;
  async function read() {
    const r = await call(pathWorks);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data;
  }
  let s = await read();
  const command = (action, fields = {}) => ({
    action,
    version: s.version,
    key: randomUUID(),
    ...fields,
  });
  async function post(body, status = 200) {
    const r = await call(pathWorks, "POST", body);
    assert.equal(
      r.status,
      status,
      body.action + " " + JSON.stringify(r.body).slice(0, 250) + " " + tmp,
    );
    if (status === 200) s = r.body.data;
  }
  assert.equal((await call(pathWorks, "GET", null, otherToken)).status, 404);
  assert.equal(s.choices.length, 1);
  const second = await call("/concerns", "POST", {
    ...anchor,
    idempotencyKey: randomUUID(),
    title: "Another joint",
    assertion: "Staining near a joint.",
  });
  assert.equal(second.status, 200);
  s = await read();
  assert.equal(s.choices.length, 2);
  await post(command("draft", {}), 422);
  const draft = command("draft", {
    selection: s.choices.find((c) => c.concernId === cid).id,
    name: "Alder Property Maintenance",
    email: "alder@example.invalid",
    message: "Inspect the rear gutter joint and downpipe.",
    include: true,
  });
  await post(draft);
  await post(draft);
  await post({ ...draft, message: "Changed" }, 409);
  assert.equal(s.requests.length, 1);
  const latest = () => s.requests.at(-1);
  const approve = () =>
    post(
      command("approve", {
        selection: draft.selection,
        revision: latest().revision,
      }),
    );
  await approve();
  assert.equal(latest().outbound_payload.observation, s.text);
  await post(command("dispatch", { revision: 2, outcome: "failed" }));
  assert.deepEqual(s.deliveries[0].payload, latest().outbound_payload);
  await post({
    ...draft,
    version: s.version,
    key: randomUUID(),
    include: false,
    email: "repairs@example.invalid",
  });
  await post(command("dispatch", { revision: 3, outcome: "sent" }), 409);
  await approve();
  const preview = latest().outbound_payload;
  assert.deepEqual(Object.keys(preview).sort(), ["message", "recipient"]);
  const dispatch = (outcome) =>
    command("dispatch", { revision: latest().revision, outcome });
  await observation.link.update({ is_active: false });
  assert.notEqual(
    (await call(pathWorks, "POST", dispatch("sent"))).status,
    200,
  );
  await observation.link.update({ is_active: true });
  await post(dispatch("failed"));
  await post(dispatch("ambiguous"));
  await post(dispatch("sent"), 409);
  await post(
    command("reconcile", {
      deliveryId: s.deliveries.at(-1).id,
      outcome: "failed",
    }),
  );
  const sent = dispatch("sent");
  await post(sent);
  await post(sent);
  assert.deepEqual(s.deliveries.at(-1).payload, preview);
  assert.equal(s.deliveries.length, 4);
  const proposal = await source("quote", null, "2026-05-08");
  const offer = {
    revision: 4,
    providerId: latest().provider_contact_id,
    scope:
      "Clear rear outlet, reseal one joint and water-test the joint and downpipe.",
    exclusions: "Interior finishes and investigation of concealed damp.",
    amount: "360.00",
    currency: "GBP",
    issued: "2026-05-08",
    valid: "2026-06-07",
    reference: "AW-018-Q",
    sourceId: proposal.evidence.id,
  };
  await post(command("quote", { ...offer, providerId: 0 }), 409);
  await post(
    command("quote", {
      ...offer,
      reference: "draft",
      amount: "380",
      synthetic: true,
      sourceId: null,
    }),
  );
  await post(command("quote", offer));
  await post(command("quote", offer), 409);
  assert.equal(s.quotes[1].vat_statement, null);
  const decision = {
    quoteId: s.quotes[1].id,
    date: "2026-05-09",
    decision: "accepted",
    basis: "Owner recorded an agreement by phone.",
  };
  await post(
    command("decision", { ...decision, quoteId: s.quotes[0].id }),
    409,
  );
  await post(command("decision", { ...decision, date: "2026-06-08" }), 422);
  const yes = command("decision", decision);
  await Promise.all([post(yes), post(yes)]);
  assert.equal(s.orders.length, 1);
  const order = () => s.orders[0];
  assert.equal(order().visits.length, 0);
  const orderId = order().id;
  const save = (action, fields, status) =>
    post(command(action, { orderId, ...fields }), status);
  const visit = {
    date: "2026-05-21",
    basis: "Agreed by telephone",
    state: "proposed",
  };
  await save("visit", visit);
  const visitId = order().visits[0].id;
  for (const state of ["confirmed", "attended"])
    await save("visit", { ...visit, visitId, state });
  await save("visit", { ...visit, date: "2026-10-25" });
  const secondVisit = order().visits.at(-1).id;
  for (const state of ["rescheduled", "confirmed", "missed"])
    await save("visit", {
      ...visit,
      date: "2026-10-26",
      state,
      visitId: secondVisit,
    });
  await save(
    "visit",
    { ...visit, visitId: secondVisit, state: "confirmed" },
    409,
  );
  await save("visit", visit);
  await save("visit", {
    ...visit,
    visitId: order().visits.at(-1).id,
    state: "cancelled",
  });
  await save(
    "work",
    {
      state: "reported_complete",
      amount: "840.00",
      date: visit.date,
      basis: "Additional works",
    },
    409,
  );
  await save("work", {
    date: visit.date,
    state: "reported_complete",
    basis: "Owner reports local repair.",
  });
  const invoice = await source("repair-invoice", null, "2026-05-22");
  for (const kind of ["recorded_work", "inspection_observation"]) {
    const r = await call(
      route,
      "POST",
      review(invoice, kind, randomUUID(), {
        eventDate: visit.date,
        author: {
          status: "passage_attributed",
          name: "Alder Property Maintenance",
        },
        ...(kind === "inspection_observation"
          ? {
              testedScope: "Water test at rear joint",
              limits: "No internal damp assessment.",
            }
          : {}),
      }),
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
    s = await read();
    await save("evidence", {
      visitId,
      recordId: s.records.find((a) => a.kind === kind).revisionId,
    });
  }
  assert.equal(order().links.length, 2);
  const bill = {
    date: "2026-05-22",
    reference: "AW-018-I",
    amount: "360.00",
    currency: "GBP",
    providerEmail: "repairs@example.invalid",
    basis: "Invoice",
    status: "evidenced",
    sourceId: invoice.evidence.id,
  };
  await save("invoice", bill);
  const balance = () => order().invoices[0].remaining;
  assert.equal(balance(), null);
  const proof = await source(
    "AW-018-P-gutter-payment-receipt",
    null,
    "2026-05-26",
  );
  const payment = {
    ...bill,
    invoiceId: order().invoices[0].id,
    kind: "payment",
    date: "2026-05-26",
    reference: "AW-018-P",
    sourceId: proof.evidence.id,
    basis: "Receipt for AW-018-I",
  };
  await save("payment", { ...payment, currency: "EUR" }, 422);
  await save("payment", payment);
  await save("payment", payment, 409);
  await post(
    command("source", {
      documentId: proof.doc.id,
      page: 1,
      date: "2026-05-27",
    }),
  );
  const duplicate = s.sources
    .filter((x) => x.name === proof.doc.name)
    .find((x) => x.id !== proof.evidence.id);
  await save(
    "payment",
    { ...payment, reference: "Duplicate", sourceId: duplicate.id },
    409,
  );
  await save("check", { date: "2026-06-01" });
  await save("check", { date: "2026-06-01" });
  s = await read();
  assert.equal(balance(), "0.00");
  assert.equal(order().reminder.due_date, "2026-06-01");
  assert.equal(
    (await call("/tasks?status=open")).body.data.filter(
      (t) => t.title === "Check the repair",
    ).length,
    1,
  );
  assert(!JSON.stringify((await call(account)).body).includes("AW-018-P"));
  await proof.link.update({ is_active: false });
  s = await read();
  assert.equal(balance(), null);
  assert.equal(order().payments[0].unavailable, true);
  await proof.link.update({ is_active: true });
  await save("payment", {
    ...payment,
    reference: "refund",
    kind: "refund",
    amount: "10.25",
    sourceId: null,
    status: "reported",
  });
  assert.equal(balance(), "10.25");
  await save("payment", {
    ...payment,
    reference: "partial",
    amount: "10.26",
    sourceId: null,
    status: "reported",
  });
  assert.equal(balance(), "-0.01");
  await save("payment", {
    ...payment,
    reference: "partial",
    amount: "10.26",
    sourceId: null,
    status: "reversed",
    supersedes: order().payments.at(-1).id,
  });
  assert.equal(balance(), "10.25");
  await post(command("quote", { ...offer, reference: "variation" }));
  await post(
    command("decision", {
      ...decision,
      decision: "declined",
      quoteId: s.quotes.at(-1).id,
      date: "2026-06-07",
    }),
  );
  assert.equal(s.orders.length, 1);
  await proposal.link.update({ is_active: false });
  s = await read();
  assert.deepEqual(s.orders, [{ id: orderId, unavailable: true }]);
  await observation.link.update({ is_active: false });
  assert.notEqual((await call(pathWorks)).status, 200);
  console.log(
    "PASS • survey → private request → simulated delivery → quotation revisions → decision → visit → work and test → invoice → receipt → check, access loss and adjustments",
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
