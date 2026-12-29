const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
module.exports = async ({
  port,
  token,
  otherToken,
  call,
  models,
  home,
  user,
  survey,
}) => {
  const upload = async (filename = "survey.pdf") => {
    const data = new FormData();
    data.append("propertyId", home.id);
    data.append(
      "documents",
      new Blob(
        [
          fs.readFileSync(
            path.join(__dirname, "investor-demo/fixtures", filename),
          ),
        ],
        { type: "application/pdf" },
      ),
      "inspection.pdf",
    );
    const res = await fetch(
      `http://127.0.0.1:${port}/api/user-documents/upload`,
      { method: "POST", headers: { authorization: token }, body: data },
    );
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body.data.documents[0];
  };
  const doc = await upload();
  assert.equal(doc.recommendation_review?.count, 1, JSON.stringify(doc));
  const list = async () => {
    const r = await call("/recommendations");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data;
  };
  const [initial] = await list();
  assert.equal(initial.verb, "Investigate");
  assert.match(initial.excerpt, /staining/i);
  const decide = (decision, revision, extra = {}, auth = token) =>
    call(
      "/recommendations/" + initial.id + "/decision",
      "POST",
      { decision, revision, ...extra },
      auth,
    );
  assert.equal((await decide("approve", 1, {}, otherToken)).status, 409);
  assert.equal(
    (await decide("edit", 1, { title: "Arrange inspection" })).status,
    200,
  );
  assert.equal((await decide("approve", 1)).status, 409);
  let revision = 2;
  for (const [choice, extra] of [
    ["defer", { reviewOn: "2099-01-01" }],
    ["dismiss", { reason: "Later" }],
    ["dispute", { reason: "Check source" }],
  ]) {
    assert.equal((await decide(choice, revision++, extra)).status, 200);
    assert.equal((await decide("reconsider", revision++)).status, 200);
  }
  assert.equal(
    await models.PropertyTask.count({ where: { property_id: home.id } }),
    0,
  );
  const reviewService = require("../services/recommendations");
  const original = models.PropertyTaskStatusEvent.create;
  try {
    models.PropertyTaskStatusEvent.create = async () => {
      throw Error("simulated failure");
    };
    await assert.rejects(
      reviewService.decide(user.id, home.id, initial.id, {
        decision: "approve",
        revision,
      }),
      /simulated failure/,
    );
  } finally {
    models.PropertyTaskStatusEvent.create = original;
  }
  assert.equal(
    await models.PropertyTask.count({ where: { property_id: home.id } }),
    0,
  );
  assert.equal((await list())[0].revision, revision);
  const both = await Promise.all([
    decide("approve", revision),
    decide("approve", revision),
  ]);
  for (const r of both) assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(both[0].body.data.taskId, both[1].body.data.taskId);
  assert.equal((await upload()).recommendation_review.count, 0);
  assert.equal((await list()).length, 0);
  assert.equal(
    await models.PropertyTask.count({ where: { property_id: home.id } }),
    1,
  );
  const taskRow = await models.PropertyTask.findByPk(both[0].body.data.taskId);
  const evidence = await models.EvidenceSource.findByPk(taskRow.source_id);
  const link = await models.PropertyDocument.findByPk(
    evidence.property_document_id,
  );
  const page = await survey.getPage(user.id, evidence.user_document_id, 1);
  const invoice = await upload("repair-invoice.pdf");
  assert.equal(invoice.recommendation_review.count, 0);
  const decisionSource = async (actor) => ({
    ownerId: actor,
    scope: "Personal",
    origin: "comparison",
    qualifiers: ["comparable"],
    signal: "alternatives",
    authorised: true,
    readable: true,
    current: true,
    subject: "two listings",
    revision: 1,
    reference: "comparison-v1",
    title: "Compare annual costs",
  });
  const personal = await reviewService.scopedReview(user.id, decisionSource);
  assert.equal(personal.destination, "Personal workspace");
  const approved = await reviewService.scopedReview(user.id, decisionSource, {
    id: personal.id,
    revision: 1,
    decision: "approve",
  });
  assert.equal(approved.status, "approved");
  assert.equal(
    await models.PropertyTask.count({ where: { property_id: home.id } }),
    1,
  );
  const follow = async (actor) => ({
    ...(await decisionSource(actor)),
    reference: "compare-result",
    after: personal.id,
    title: "Check it.",
  });
  const scoped = (resolve, input) =>
    reviewService.scopedReview(user.id, resolve, input);
  const uncertain = async (actor) => ({
    ...(await decisionSource(actor)),
    ambiguous: true,
  });
  const candidate = await scoped(uncertain);
  await scoped(uncertain, {
    id: candidate.id,
    decision: "edit",
    revision: 1,
    title: "Check one listing",
  });
  await assert.rejects(
    scoped(uncertain, { id: candidate.id, decision: "approve", revision: 2 }),
    /matching source/,
  );
  const child = await scoped(follow);
  assert(child.clarification && child.waiting);
  const edited = await scoped(follow, {
    id: child.id,
    revision: 1,
    decision: "edit",
    title: "Check annual charges",
  });
  assert(!edited.clarification);
  const accept = {
    id: child.id,
    revision: edited.revision,
    decision: "approve",
  };
  await assert.rejects(scoped(follow, accept), /earlier action/);
  const progress = {
    id: personal.id,
    revision: approved.revision,
    decision: "progress",
    status: "completed",
  };
  await assert.rejects(
    scoped(
      async (actor) => ({ ...(await decisionSource(actor)), current: false }),
      progress,
    ),
  );
  await assert.rejects(
    scoped(
      async (actor) => ({
        ...(await decisionSource(actor)),
        evidence: { basis: "verified" },
      }),
      progress,
    ),
  );
  const result = await scoped(
    async (actor) => ({
      ...(await decisionSource(actor)),
      evidence: { basis: "verified", proof: "comparison:1" },
    }),
    progress,
  );
  assert.equal(result.outcome.actor, user.id);
  assert.equal(result.outcome.basis, "verified");
  assert.equal((await scoped(follow)).status, "pending");
  const accepted = await scoped(follow, accept);
  assert.equal(accepted.status, "approved");
  const cancelled = await scoped(follow, {
    id: child.id,
    revision: accepted.revision,
    decision: "progress",
    status: "cancelled",
    basis: "verified",
  });
  assert.equal(cancelled.outcome.basis, "reported");
  assert.equal(cancelled.status, "cancelled");
  console.log(
    "PASS scoped prerequisites, fresh approval, evidence, cancellation and revoked authority",
  );
  const generated = await call("/tasks/generate", "POST", {});
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  assert.equal(
    await models.PropertyTask.count({ where: { property_id: home.id } }),
    1,
  );
  const suggestions = await list();
  assert(suggestions.length > 0);
  const rule = suggestions[0];
  const request = (r, decision, extra = {}) =>
    call("/recommendations/" + r.id + "/decision", "POST", {
      revision: r.revision,
      decision,
      ...extra,
    });
  assert.equal(
    (await request(rule, "edit", { title: rule.title, after: rule.id })).status,
    422,
  );
  assert.equal(
    (await request(rule, "edit", { title: "Inspect either appliance." }))
      .status,
    200,
  );
  rule.revision++;
  assert((await list()).find((r) => r.id === rule.id).clarification);
  assert.equal((await request(rule, "approve")).status, 422);
  assert.equal(
    (
      await request(rule, "edit", {
        title: "Check the first service record",
        after: initial.id,
      })
    ).status,
    200,
  );
  rule.revision++;
  assert((await list()).find((r) => r.id === rule.id).waiting);
  assert.equal((await request(rule, "approve")).status, 422);
  // Explicitly revise the plan without changing the original repair.
  assert.equal(
    (
      await request(rule, "edit", {
        title: "Check the first service record",
        after: null,
      })
    ).status,
    200,
  );
  rule.revision++;
  const saved = await call(
    "/recommendations/" + rule.id + "/decision",
    "POST",
    { decision: "approve", revision: rule.revision },
  );
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const complete = await call("/tasks/" + saved.body.data.taskId, "PATCH", {
    status: "completed",
  });
  assert.equal(complete.status, 200, JSON.stringify(complete.body));
  const [outcomes] = await require("../config/database").query(
    "SELECT status,outcome FROM approved_actions WHERE task_id=?",
    { replacements: [saved.body.data.taskId] },
  );
  assert.equal(outcomes[0].status, "completed");
  assert.equal(outcomes[0].outcome.basis, "reported");
  const db = require("../config/database");
  const opts = { replacements: [saved.body.data.taskId] };
  await db.query(
    "UPDATE approved_actions SET outcome=JSON_REMOVE(outcome,'$.history') WHERE task_id=?",
    opts,
  );
  assert.equal(
    (
      await call("/tasks/" + saved.body.data.taskId, "PATCH", {
        status: "open",
      })
    ).status,
    200,
  );
  const [reopened] = await db.query(
    "SELECT outcome FROM approved_actions WHERE task_id=?",
    opts,
  );
  assert.deepEqual(
    reopened[0].outcome.history.map((e) => e.taskStatus),
    ["completed", "open"],
  );
  console.log(
    "PASS rollback and retry, personal isolation, non-document rule approval and reported outcome",
  );
  const observation = {
    link,
    passage: {
      sourceId: evidence.id,
      version: "sha256:" + page.digest,
      digest: page.digest,
      page: 1,
      start: evidence.locator.start,
      end: evidence.locator.end,
    },
  };
  console.log(
    "PASS authenticated PDF upload, no seeded task, private review, stale rejection, edit, defer, dismiss, dispute, simultaneous approval and repeat upload",
  );
  return { taskRow, observation };
};
