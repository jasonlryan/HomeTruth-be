"use strict";
const db = require("../config/database");
const { discover, query, reject } = require("./actionSources");
const { digest, transition, version } = require("./recommendationPolicy");
const { record, update, write } = require("./recommendations").ledger;
const { PropertyTask, PropertyTaskStatusEvent } = require("../models");
const {
  prepare,
  amend,
  previewToken,
  household,
  today,
} = require("./actionPolicy");
async function observations(user, home, tx) {
  const result = [];
  const { readAccount } = require("./propertyConcernAccount");
  for (const concern of await query(
    tx,
    "SELECT id FROM property_concerns WHERE property_id=? AND created_by_user_id=? AND archived_at IS NULL",
    home,
    user,
  )) {
    let account;
    try {
      account = await readAccount(user, home, concern.id, tx);
    } catch (e) {
      if (e.statusCode === 404) continue;
      throw e;
    }
    for (const a of account.assertions.filter(
      (a) => a.kind === "observation" && !a.disputed,
    )) {
      const [x] = await query(
        tx,
        "SELECT id FROM concern_association_revisions WHERE association_id=? AND concern_id=? AND property_id=? AND revision=?",
        a.associationId,
        concern.id,
        home,
        a.revision,
      );
      if (x) result.push({ id: x.id, concern: concern.id, label: a.assertion });
    }
  }
  return result;
}
async function review(user, input) {
  return db.transaction(async (tx) => {
    const q = (s, ...args) => query(tx, s, ...args);
    await q("SELECT id FROM users WHERE id=? FOR UPDATE", user);
    if (
      input.area === "shortlist" &&
      ["discard", "charges"].includes(input.decision)
    ) {
      if (!Number.isSafeInteger(input.bookmark)) reject();
      const [row] = await q(
        "SELECT property_details FROM bookmarked_listings WHERE id=? AND user_id=? FOR UPDATE",
        input.bookmark,
        user,
      );
      if (!row) reject();
      const x = row.property_details;
      if (input.decision === "charges") {
        if (
          !Number.isFinite(input.amount) ||
          input.amount < 0 ||
          input.amount > 1e8
        )
          reject();
        x.ownerAnnualGBP = input.amount;
      } else x.removedFromShortlist = true;
      await write(
        tx,
        "UPDATE bookmarked_listings SET property_details=?,updatedAt=NOW() WHERE id=? AND user_id=?",
        [JSON.stringify(x), input.bookmark, user],
      );
      return { saved: true };
    }
    const { result, auth, home, grant, notes } = await discover(
      user,
      input,
      tx,
    );
    const ctx = {
      tx,
      user,
      auth: auth || { id: grant || user, access_revision: 1 },
    };
    const cards = [];
    if (input.key && !result.some((c) => c.key === input.key)) reject();
    // Resolve the whole shortlist under one owner lock, including prior decisions.
    const saved = result.length
      ? await q(
          "SELECT * FROM recommendations WHERE owner_id=? AND source_key IN (?) FOR UPDATE",
          user,
          result.map((c) => c.key),
        )
      : [];
    const byKey = new Map(saved.map((row) => [row.source_key, row]));
    const actions = saved.length
      ? await q(
          "SELECT * FROM approved_actions WHERE recommendation_id IN (?) FOR UPDATE",
          saved.map((r) => r.id),
        )
      : [];
    const byId = new Map(actions.map((row) => [row.recommendation_id, row]));
    for (const c of result) {
      let r = byKey.get(c.key);
      const active = c.key === input.key;
      if (!r && active) {
        if (input.decision !== "review") reject();
        const isHome = c.scope === "Home";
        const basis = {
          kind: "adapter",
          version,
          origin: c.origin,
          reference: c.reference,
          revision: c.revision,
          signal: c.signal,
          home,
          targetRelationship: auth?.id,
          targetRevision: auth?.access_revision,
          receivedAt: c.values.receivedAt || new Date().toISOString(),
        };
        const [id] = await write(
          tx,
          "INSERT INTO recommendations(owner_id,scope,property_id,relationship_id,authority_revision,programme_access_id,source_key,basis,verb,title) VALUES(?,?,?,?,?,?,?,?,?,?)",
          [
            user,
            c.scope.toLowerCase(),
            isHome ? home : null,
            isHome ? auth.id : null,
            isHome ? auth.access_revision : null,
            grant,
            c.key,
            JSON.stringify(basis),
            c.verb,
            c.title,
          ],
        );
        [r] = await q("SELECT * FROM recommendations WHERE id=?", id);
        await record(ctx, r, "suggest");
      }
      let action = r && byId.get(r.id);
      if (active && input.decision !== "review") {
        const { decision, revision, details: d = {} } = input;
        if (input.id !== r.id) reject();
        if (decision === "approve" && action?.approved_revision === revision) {
          // A retry reads the original authorised target.
        } else {
          if (revision !== r.revision) reject();
          if (action) {
            if (
              ![
                "save",
                "preview",
                "share",
                "withdraw",
                "confirm",
                "close",
              ].includes(decision) ||
              action.status !== "planned"
            )
              reject();
            if (
              !{
                plan: ["save", "preview", "share"],
                claim: ["save"],
                item: ["save"],
                transfer: ["save"],
                aggregate: ["save"],
                event: ["save", "confirm", "close"],
                preference: ["withdraw"],
              }[c.origin]?.includes(decision)
            )
              reject();
            const value = amend(c, action.outcome.value, d, decision);
            if (
              c.origin === "event" &&
              decision === "confirm" &&
              d.association
            ) {
              const match = (await observations(user, home, tx)).find(
                (x) => x.id === d.association,
              );
              if (!match) reject();
              await write(
                tx,
                "INSERT INTO concern_task_links(property_id,actor_user_id,relationship_id,request_key,recorded_at,concern_id,task_id,association_revision_id) VALUES(?,?,?,?,NOW(),?,?,?)",
                [
                  home,
                  user,
                  auth.id,
                  "alert:" + r.id,
                  match.concern,
                  action.task_id,
                  match.id,
                ],
              );
              value.linked = true;
            }
            if (c.origin === "item") {
              const item = await require("../models/homeItem").findOne({
                where: { id: value.item, property_id: home, archived: false },
                transaction: tx,
                lock: tx.LOCK.UPDATE,
              });
              if (!item) reject();
              const history = item.record.history || [];
              if (history.length >= 200) reject();
              const event = {
                eventId: require("crypto").randomUUID(),
                visitId: require("crypto").randomUUID(),
                type: "care",
                date: value.performed,
                description: value.result,
                status: "completed",
                sourceKind: "owner_declaration",
                source: "Owner report",
                recordedAt: new Date().toISOString(),
                recordedBy: user,
              };
              await item.update(
                {
                  record: { ...item.record, history: [...history, event] },
                  version: item.version + 1,
                },
                { transaction: tx },
              );
            }

            const done =
              !["plan", "event"].includes(c.origin) || value.state === "closed";
            action.status =
              decision === "withdraw"
                ? "cancelled"
                : done
                  ? "completed"
                  : "planned";
            action.outcome = {
              value,
              actor: user,
              at: new Date(),
              basis: "reported",
            };
            await write(
              tx,
              "UPDATE approved_actions SET outcome=?,status=? WHERE id=?",
              [JSON.stringify(action.outcome), action.status, action.id],
            );
            if (done && action.task_id) {
              const [changed] = await PropertyTask.update(
                {
                  status: "completed",
                  completed_at: new Date(),
                  status_updated_by_user_id: user,
                  status_updated_at: new Date(),
                },
                {
                  where: {
                    id: action.task_id,
                    property_id: home,
                    assigned_user_id: user,
                    status: "open",
                  },
                  transaction: tx,
                },
              );
              if (changed !== 1) reject();
              await PropertyTaskStatusEvent.create(
                {
                  property_task_id: action.task_id,
                  property_id: home,
                  user_id: user,
                  from_status: "open",
                  to_status: "completed",
                  reason: "reported",
                },
                { transaction: tx },
              );
            }
            await update(ctx, r, { reason: action.outcome }, decision);
          } else {
            if (
              decision === "approve" &&
              require("./reviewConstraints").clarification(r.title)
            )
              reject("Clarify the next step.", 422);
            const next = transition(
              r,
              {
                decision,
                reviewOn: d.reviewOn,
                reason: d.reason,
                title: d.title,
              },
              today(),
            );
            if (decision === "approve") {
              const value = prepare(c, d);
              let task = null;
              if (household.has(c.origin)) {
                task = await PropertyTask.create(
                  {
                    property_id: home,
                    assigned_user_id: user,
                    task_type:
                      c.origin === "item"
                        ? "service_due"
                        : "known_issue_follow_up",
                    title: r.title,
                    status: "open",
                    source_type: "rule",
                    source_model: "Recommendation",
                    source_id: r.id,
                    priority: c.origin === "event" ? "high" : "medium",
                    generation_key: "review:" + c.key,
                    due_date: value.due || null,
                    generated_at: new Date(),
                  },
                  { transaction: tx },
                );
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
              action = {
                status: c.origin === "comparison" ? "completed" : "planned",
                task_id: task?.id || null,
                outcome: {
                  value,
                  at: new Date(),
                  actor: user,
                  basis: "reported",
                },
              };
              next.reason = action.outcome;
              await write(
                tx,
                "INSERT INTO approved_actions(recommendation_id,approved_revision,task_id,status,outcome) VALUES(?,?,?,?,?)",
                [
                  r.id,
                  r.revision,
                  action.task_id,
                  action.status,
                  JSON.stringify(action.outcome),
                ],
              );
            }
            await update(ctx, r, next, decision);
          }
        }
      }
      const value = action?.outcome?.value;
      if (
        c.origin === "preference" &&
        value &&
        Date.parse(value.expires) <= Date.now()
      )
        continue;
      if (c.origin === "event" && value?.state === "observed")
        c.values.choices = await observations(user, home, tx);
      cards.push({
        ...c,
        clarification:
          r && require("./reviewConstraints").clarification(r.title),
        title: r?.title || c.title,
        id: r?.id,
        revision: r?.revision,
        receivedAt: r?.basis.receivedAt || c.values.receivedAt,
        status: r?.status || "available",
        reviewOn: r?.review_on,
        taskId: action?.task_id,
        progress: action?.status,
        value,
        token: value?.preview ? previewToken(value.preview) : undefined,
      });
    }
    return {
      cards: cards.sort(
        (a, b) => Number(b.origin === "event") - Number(a.origin === "event"),
      ),
      notes: [...new Set(notes)],
    };
  });
}
async function visibleTask(user, home, task, tx) {
  if (task.assigned_user_id !== user) return false;
  const check = async (t) => {
    const [r] = await query(
      t,
      "SELECT source_key FROM recommendations WHERE id=? AND property_id=? AND owner_id=? AND status='approved'",
      task.source_id,
      home,
      user,
    );
    if (!r) return false;
    const { result } = await discover(user, { area: "home", home }, t);
    return result.some((x) => x.key === r.source_key);
  };
  try {
    return await (tx ? check(tx) : db.transaction(check));
  } catch {
    return false;
  }
}
async function communication(user, home, relationship) {
  if (!relationship?.id || !relationship.access_revision) return null;
  const [row] = await query(
    null,
    "SELECT a.outcome,a.status,p.communication_tone,p.communication_style FROM approved_actions a JOIN recommendations r ON a.recommendation_id=r.id JOIN profile_preferences p ON p.user_id=r.owner_id AND p.use_profile_personalization=1 WHERE r.owner_id=? AND r.scope='personal' AND r.status='approved' AND r.basis->>'$.origin'='preference' AND r.basis->>'$.home'=? AND r.basis->>'$.targetRelationship'=? AND r.basis->>'$.targetRevision'=? ORDER BY r.id DESC LIMIT 1",
    user,
    String(home),
    String(relationship.id),
    String(relationship.access_revision),
  );
  const value = row?.outcome?.value;
  if (
    !value ||
    row.status !== "planned" ||
    value.withdrawnAt ||
    !(Date.parse(value.expires) > Date.now()) ||
    Object.keys(value.selected).some((key) => row[key] !== value.selected[key])
  )
    return null;
  return Object.values(value.selected)
    .filter((x) =>
      [
        "formal",
        "friendly",
        "encouraging",
        "bullet_points",
        "narrative_summary",
        "visual_aids",
      ].includes(x),
    )
    .join(", ");
}
module.exports = { review, visibleTask, prepare, amend, communication };
