const { clarification, prerequisite, outcome } = require("./reviewConstraints");
const db = require("../config/database");
const { QueryTypes } = require("sequelize");
const {
  PropertyTask,
  PropertyTaskStatusEvent,
  UserDocument,
} = require("../models");
const survey = require("./surveyPassageService");
const {
  digest,
  passages,
  transition,
  version,
} = require("./recommendationPolicy");
const accessFor = require("./propertyContextSourceAccess");
const sql = (transaction, query, replacements) =>
  db.query(query, { transaction, replacements, type: QueryTypes.SELECT });
const write = (transaction, query, replacements) =>
  db.query(query, { transaction, replacements });
const today = () => new Date().toISOString().slice(0, 10);
const fail = (
  message = "This source or review is no longer available.",
  statusCode = 409,
) => {
  throw Object.assign(Error(message), { statusCode });
};
const Tasks = () => require("./propertyTaskService");
async function context(user, home, tx) {
  const auth = await Tasks().reviewAuthority(user, home, tx);
  return {
    user,
    home,
    tx,
    auth,
    opts: { transaction: tx, lock: tx.LOCK.UPDATE },
  };
}
async function record(ctx, row, decision, reason = null) {
  const { tx, user, auth } = ctx;
  await write(
    tx,
    "INSERT INTO recommendation_events(recommendation_id,revision,actor_id,decision,snapshot) VALUES(?,?,?,?,?)",
    [
      row.id,
      row.revision,
      user,
      decision,
      JSON.stringify({
        title: row.title,
        dueDate: row.due_date,
        status: row.status,
        reviewOn: row.review_on,
        reason,
        authority: auth.id,
        accessRevision: auth.access_revision,
        source: row.source_key,
        after: row.basis?.after ?? null,
      }),
    ],
  );
}
async function suggest(ctx, key, basis, verb, title, due = null) {
  const { user, home, tx, auth } = ctx;
  const fingerprint = digest([
    home,
    auth.id,
    auth.access_revision,
    version,
    verb,
    key,
  ]);
  const [existing] = await sql(
    tx,
    "SELECT id FROM recommendations WHERE owner_id=? AND source_key=? FOR UPDATE",
    [user, fingerprint],
  );
  if (existing) return false;
  const [id] = await write(
    tx,
    "INSERT INTO recommendations(owner_id,property_id,relationship_id,authority_revision,scope,source_key,basis,verb,title,due_date) VALUES(?,?,?,?,'home',?,?,?,?,?)",
    [
      user,
      home,
      auth.id,
      auth.access_revision,
      fingerprint,
      JSON.stringify({ ...basis, version }),
      verb,
      title,
      due,
    ],
  );
  await record(
    ctx,
    {
      id,
      title,
      due_date: due,
      status: "pending",
      revision: 1,
      source_key: fingerprint,
    },
    "suggest",
  );
  return true;
}
async function scan(user, home, documentId) {
  await require("./propertyDocumentService").assertCanLinkToProperty(
    user,
    home,
  );
  if (!(await survey.findActiveLink(home, documentId))) fail();
  const pages = await survey.getPage(user, documentId, 1, { scanLimit: 50 });
  if (!pages.some((p) => p.text.trim()))
    fail("No readable text. Try a searchable PDF.", 422);
  const found = pages.flatMap(passages);
  return db.transaction(async (tx) => {
    const ctx = await context(user, home, tx);
    const link = await survey.findActiveLink(home, documentId, ctx.opts);
    if (!link) fail();
    const access = accessFor(user, home, ctx.opts);
    await access.prepare([link], "link");
    if (!(await access.link(link))) fail();
    const doc = await UserDocument.findOne({
      ...ctx.opts,
      where: { id: documentId, user_id: user, is_active: true },
    });
    if (!doc) fail();
    // A replacement must never inherit a review of different content.
    for (const row of await rows(ctx)) {
      const original = row.basis.passage;
      if (
        !original ||
        original.documentId !== documentId ||
        original.digest === pages[original.pageNumber - 1]?.digest
      )
        continue;
      if (row.status === "approved") {
        await write(
          tx,
          "UPDATE approved_actions SET status='blocked' WHERE recommendation_id=? AND status IN ('planned','in_progress')",
          [row.id],
        );
      } else if (["pending", "deferred"].includes(row.status)) {
        await update(ctx, row, { status: "superseded" }, "source_changed");
      }
    }
    let count = 0;
    for (const { title, verb, ...locator } of found) {
      const passage = { ...locator, documentId, propertyDocumentId: link.id };
      if (
        await suggest(
          ctx,
          [locator.digest, locator.start, locator.end],
          {
            kind: "passage",
            subject: { home, documentId },
            priority: "medium",
            dateBasis: "none",
            rationale:
              "The document explicitly suggests this step. Check the cited passage and its limits.",
            limits: "No diagnosis or completion inferred",
            passage,
            name: doc.name,
            authorText: title,
            method: "Explicit document instruction",
          },
          verb,
          title,
        )
      )
        count++;
    }
    return {
      count,
      pages: pages.length,
      partial: pages.length < pages[0].pageCount,
    };
  });
}
async function queueRule(ctx, payload) {
  const verb =
    {
      known_issue_follow_up: "Investigate",
      service_due: "Schedule",
      evidence_improvement: "Record",
    }[payload.task_type] || "Verify";
  return suggest(
    ctx,
    [
      payload.generation_key,
      payload.title,
      payload.description,
      payload.due_date,
      payload.recommended_action,
    ],
    { kind: "rule", payload, method: "Home record rule" },
    verb,
    payload.title,
    payload.due_date,
  );
}
async function validate(ctx, row) {
  const { user, home, tx, opts } = ctx,
    b = row.basis;
  if (b.kind==="adapter" || b.version !== version) return false;
  if (b.kind === "rule") {
    const inputs = (ctx.inputs ??= await Tasks().reviewInputs(user, home, tx));
    return inputs.some(
      (p) =>
        [
          p.generation_key,
          p.generation_key + ":relationship:" + ctx.auth.id,
        ].includes(b.payload.generation_key) &&
        ["title", "description", "due_date", "recommended_action"].every(
          (k) => p[k] === b.payload[k],
        ),
    );
  }
  const p = b.passage,
    link = await survey.findActiveLink(home, p.documentId, opts);
  if (!link || link.id !== p.propertyDocumentId) return false;
  const access = accessFor(user, home, opts);
  await access.prepare([link], "link");
  if (!(await access.link(link))) return false;
  try {
    const key = p.documentId + "-" + p.pageNumber;
    const cache = (ctx.pages ??= new Map());
    if (!cache.has(key))
      cache.set(
        key,
        await survey.getPage(user, p.documentId, p.pageNumber, {
          transaction: tx,
        }),
      );
    const page = cache.get(key);
    if (!survey.selectionMatchesPage(page, p)) return false;
    return page.text.slice(Math.max(0, p.start - 800), p.end);
  } catch (e) {
    if ([404, 422].includes(e.statusCode)) return false;
    throw e;
  }
}
async function rows(ctx, id) {
  const { tx, user, home, auth } = ctx;
  return sql(
    tx,
    `SELECT r.*,a.task_id,a.approved_revision,a.status AS progress,a.outcome FROM recommendations r LEFT JOIN approved_actions a ON a.recommendation_id=r.id WHERE r.owner_id=? AND r.property_id=? AND r.relationship_id=? AND r.authority_revision=? ${id ? "AND r.id=?" : ""} ORDER BY r.id DESC FOR UPDATE`,
    [user, home, auth.id, auth.access_revision, ...(id ? [id] : [])],
  );
}
async function update(ctx, row, next, decision) {
  const previous = row.revision;
  Object.assign(row, { review_on: null }, next, { revision: previous + 1 });
  await write(
    ctx.tx,
    "UPDATE recommendations SET title=?,due_date=?,status=?,review_on=?,revision=? WHERE id=? AND revision=?",
    [
      row.title,
      row.due_date,
      row.status,
      row.review_on,
      row.revision,
      row.id,
      previous,
    ],
  );
  await record(ctx, row, decision, next.reason);
}
async function dependency(ctx, row) {
  const after = row.basis.after;
  if (after == null) return null;
  prerequisite(row.id, after);
  const [parent] = await rows(ctx, after);
  if (
    !parent ||
    !["approved", "pending", "deferred"].includes(parent.status) ||
    !(await validate(ctx, parent))
  )
    return "The earlier evidence is unavailable. Review the dependency.";
  if (
    parent.status !== "approved" ||
    parent.progress !== "completed" ||
    !parent.outcome ||
    parent.outcome.basis === "inconclusive"
  )
    return "Complete the earlier action first: " + parent.title;
  return null;
}
async function list(user, home) {
  return db.transaction(async (tx) => {
    const ctx = await context(user, home, tx),
      out = [];
    for (const row of await rows(ctx)) {
      if(row.basis.kind==="adapter") continue;
      if (["superseded", "withdrawn", "expired"].includes(row.status)) continue;
      if (row.status === "approved") {
        if (row.progress === "blocked")
          out.push({
            id: row.id,
            status: "blocked",
            title: "Review the changed evidence before continuing.",
          });
        continue;
      }
      const cite = await validate(ctx, row);
      if (!cite) continue;
      const b = row.basis;
      if (
        b.kind === "rule" &&
        (await PropertyTask.findOne({
          where: { generation_key: b.payload.generation_key },
          transaction: tx,
        }))
      )
        continue;
      out.push({
        id: row.id,
        revision: row.revision,
        title: row.title,
        dueDate: row.due_date,
        reviewOn: row.review_on,
        status: row.status,
        verb: row.verb,
        clarification: clarification(row.title),
        waiting: await dependency(ctx, row),
        after: row.basis.after ?? null,
        taskId: row.task_id,
        progress: row.progress,
        outcome: row.outcome,
        source: b.name || b.payload?.sourceModel || "Home record",
        page: b.passage?.pageNumber,
        method: b.method,
        rationale: b.rationale,
        reason: b.authorText || b.payload?.recommended_action,
        excerpt: typeof cite === "string" ? cite : null,
      });
    }
    return out;
  });
}
async function decide(user, home, id, input) {
  return db.transaction(async (tx) => {
    const ctx = await context(user, home, tx);
    const [row] = await rows(ctx, id);
    if (!row || row.progress === "blocked" || !(await validate(ctx, row)))
      fail();
    if (
      input.decision === "approve" &&
      row.status === "approved" &&
      input.revision === row.approved_revision
    )
      return { taskId: row.task_id, replayed: true };
    if (row.revision !== input.revision) fail();
    const next = transition(row, input, today());
    if (
      input.decision === "edit" &&
      Object.hasOwn(input, "after") &&
      row.basis.after !== input.after
    ) {
      if (input.after !== null) {
        prerequisite(row.id, input.after);
        const [parent] = await rows(ctx, input.after);
        if (
          !parent ||
          !["pending", "approved"].includes(parent.status) ||
          !(await validate(ctx, parent))
        )
          fail();
      }
      row.basis.after = input.after;
      await write(tx, "UPDATE recommendations SET basis=? WHERE id=?", [
        JSON.stringify(row.basis),
        row.id,
      ]);
    }
    if (next.status === "approved") {
      const reason = clarification(row.title) || (await dependency(ctx, row));
      if (reason) fail(reason, 422);
    }
    let taskId = null;
    if (next.status === "approved") {
      const b = row.basis;
      if (b.kind === "passage") {
        const saved = await Tasks().createFollowUp(
          user,
          home,
          {
            title: row.title,
            dueDate: row.due_date,
            requestId: row.source_key,
            passage: b.passage,
          },
          tx,
        );
        taskId = saved.task.id;
      } else {
        const payload = b.payload;
        const existing = await PropertyTask.findOne({
          ...ctx.opts,
          where: { generation_key: payload.generation_key },
        });
        if (existing)
          fail("This task already exists. Refresh the home record.");
        const task = await PropertyTask.create(
          {
            ...payload,
            title: row.title,
            due_date: row.due_date,
            property_id: home,
            assigned_user_id: user,
            status: "open",
            generated_at: new Date(),
          },
          { transaction: tx },
        );
        taskId = task.id;
        await PropertyTaskStatusEvent.create(
          {
            property_task_id: task.id,
            property_id: home,
            user_id: user,
            to_status: "open",
            reason: "approved",
          },
          { transaction: tx },
        );
      }
      await write(
        tx,
        "INSERT INTO approved_actions(recommendation_id,approved_revision,task_id) VALUES(?,?,?)",
        [id, row.revision, taskId],
      );
    }
    await update(ctx, row, next, input.decision);
    return { status: row.status, revision: row.revision, taskId };
  });
}
module.exports = { scan, queueRule, list, decide };
async function recordProgress(tx, taskId, user, status) {
  const progress =
    status === "completed"
      ? "completed"
      : status === "open"
        ? "planned"
        : "cancelled";
  const [action] = await sql(
    tx,
    "SELECT id,status FROM approved_actions WHERE task_id=? FOR UPDATE",
    [taskId],
  );
  if (!action) return;
  if (action.status === "blocked" && progress !== "cancelled")
    fail("Review the changed evidence before continuing.");
  await saveProgress(tx, action.id, progress, {
    ...outcome(user, progress),
    taskStatus: status,
  });
}
async function saveProgress(tx, id, status, result) {
  // Preserve prior outcomes when an owner reopens a task.
  await write(
    tx,
    `UPDATE approved_actions SET status=?,outcome=JSON_SET(CAST(? AS JSON),'$.history',
     JSON_ARRAY_APPEND(COALESCE(JSON_EXTRACT(outcome,'$.history'),IF(outcome IS NULL,JSON_ARRAY(),JSON_ARRAY(outcome))),'$',CAST(? AS JSON))) WHERE id=?`,
    [status, JSON.stringify(result), JSON.stringify(result), id],
  );
}
module.exports.recordProgress = recordProgress;

// Trusted adapters only. The adapter must re-read the authorised source inside
// this transaction (including aggregation and suppression for programme data).
// Deliberately no HTTP endpoint taking a caller's claims of authority.
async function scopedReview(user, resolve, input = {}) {
  const policy = require("./recommendationPolicy");
  return db.transaction(async (tx) => {
    const source = await resolve(user, tx);
    if (
      !source ||
      source.ownerId !== user ||
      !source.subject ||
      !source.revision ||
      !source.title ||
      !source.reference
    )
      fail();
    const target = policy.route(source);
    if (!target || !["Personal", "Programme"].includes(source.scope)) fail();
    const scope = source.scope.toLowerCase(),
      grant = scope === "programme" ? source.grantId : null;
    if (scope === "programme") {
      if (!grant || !source.programmeId || source.aggregateOnly !== true)
        fail();
      const [allowed] = await sql(
        tx,
        "SELECT id FROM partner_programme_accesses WHERE id=? AND user_id=? AND partner_programme_id=? AND status='active' AND revoked_at IS NULL FOR UPDATE",
        [grant, user, source.programmeId],
      );
      if (!allowed) fail();
    }
    const basis = {
      version,
      scope,
      grant,
      subject: source.subject,
      reference: source.reference,
      revision: source.revision,
      origin: source.origin,
      signal: source.signal,
      verb: target.verb,
      title: source.title,
    };
    if (source.after != null) basis.after = source.after;
    if (source.ambiguous === true) basis.ambiguous = true;
    const key = digest(basis),
      ctx = { tx, user, auth: { id: grant, access_revision: source.revision } };
    await sql(tx, "SELECT id FROM users WHERE id=? FOR UPDATE", [user]);
    let [row] = await sql(
      tx,
      "SELECT * FROM recommendations WHERE owner_id=? AND source_key=? FOR UPDATE",
      [user, key],
    );
    if (!row) {
      if (input.decision || input.id != null) fail();
      const [id] = await write(
        tx,
        "INSERT INTO recommendations(owner_id,scope,programme_access_id,source_key,basis,verb,title) VALUES(?,?,?,?,?,?,?)",
        [
          user,
          scope,
          grant,
          key,
          JSON.stringify(basis),
          target.verb,
          source.title,
        ],
      );
      row = {
        id,
        title: source.title,
        due_date: null,
        revision: 1,
        status: "pending",
        source_key: key,
      };
      row.basis = basis;
      await record(ctx, row, "suggest");
    }
    let waiting = false;
    if (basis.after != null) {
      prerequisite(row.id, basis.after);
      const [prior] = await sql(
        tx,
        `SELECT a.status,a.outcome FROM recommendations r LEFT JOIN approved_actions a ON r.id=a.recommendation_id WHERE r.id=? AND r.owner_id=? AND r.scope=? AND r.programme_access_id <=> ? FOR UPDATE`,
        [basis.after, user, scope, grant],
      );
      if (!prior) fail();
      waiting =
        prior.status !== "completed" ||
        !prior.outcome ||
        prior.outcome.basis === "inconclusive";
    }
    const question = () =>
      basis.ambiguous
        ? "Choose the matching source before approval."
        : clarification(row.title);
    if (input.decision === "progress") {
      if (
        row.id !== input.id ||
        row.status !== "approved" ||
        input.revision !== row.revision ||
        waiting
      )
        fail();
      const [a] = await sql(
        tx,
        "SELECT id,status FROM approved_actions WHERE recommendation_id=? FOR UPDATE",
        [row.id],
      );
      if (!a || ["completed", "cancelled", "blocked"].includes(a.status))
        fail();
      // Only a trusted resolver can attest evidence. Client claims are ignored.
      const result = outcome(user, input.status, source.evidence);
      await saveProgress(tx, a.id, input.status, result);
      await update(ctx, row, {}, "progress");
      return {
        id: row.id,
        revision: row.revision,
        status: input.status,
        outcome: result,
      };
    }
    if (input.decision) {
      if (input.id !== row.id) fail();
      if (
        input.decision === "approve" &&
        row.status === "approved" &&
        (
          await sql(
            tx,
            "SELECT id FROM approved_actions WHERE recommendation_id=? AND approved_revision=?",
            [row.id, input.revision],
          )
        ).length
      )
        return { id: row.id, status: row.status, replayed: true };
      if (input.revision !== row.revision) fail();
      const next = transition(row, input, today());
      if (next.status === "approved" && (waiting || question()))
        fail(question() || "Complete the earlier action first.", 422);
      if (next.status === "approved")
        await write(
          tx,
          "INSERT INTO approved_actions(recommendation_id,approved_revision) VALUES(?,?)",
          [row.id, row.revision],
        );
      await update(ctx, row, next, input.decision);
    }
    return {
      id: row.id,
      title: row.title,
      revision: row.revision,
      status: row.status,
      reviewOn: row.review_on,
      clarification: question(),
      waiting,
      ...target,
    };
  });
}
module.exports.scopedReview = scopedReview;
module.exports.ledger = {record,update,write};
