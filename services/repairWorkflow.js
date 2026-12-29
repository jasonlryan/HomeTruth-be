"use strict";
const db = require("../config/database");
const {
  PropertyTask,
  PropertyConcern,
  ConcernAssociationRevision,
  EvidenceSource,
  PropertyDocument,
  UserDocument,
} = require("../models");
const { QuoteRequest, QuoteDispatch } = require("../models/quoteRequest");
const HomeItem = require("../models/homeItem");
const { ContractError } = require("./concernAssociationContract");
const resolver =
  require("./concernEvidenceResolver").createConcernEvidenceResolver();
const { readAccount } = require("./propertyConcernAccount");
const {
  check,
  str,
  day,
  choose,
  amount,
  financial,
  balances,
} = require("./repairLedger");
const hash = (v) =>
  require("node:crypto")
    .createHash("sha256")
    .update(JSON.stringify(v))
    .digest("hex");
const last = (rows) => rows.at(-1);
const unavailable = "The reviewed passage or your access has changed.";
const signature = (s) =>
  hash([s.documentId, s.propertyDocumentId, s.digest, s.start, s.end]);
const locator = (s) => ({
  sourceId: s.id,
  version: s.version,
  digest: s.digest,
  page: s.page,
  start: s.start,
  end: s.end,
});
async function reviewed(principalId, propertyId, task, opts) {
  const candidates = await PropertyConcern.findAll({
    ...opts,
    where: {
      property_id: propertyId,
      created_by_user_id: principalId,
      archived_at: null,
    },
  });
  const choices = [];
  for (const c of candidates) {
    let account;
    try {
      account = await readAccount(
        principalId,
        propertyId,
        c.id,
        opts.transaction,
      );
    } catch (e) {
      if (e instanceof ContractError && e.statusCode === 404) continue;
      throw e;
    }
    const entries = [];
    for (const a of account.assertions) {
      if (
        a.kind === "observation" &&
        !a.workflow.some((t) => t.taskId === task.id)
      )
        continue;
      const rev = await ConcernAssociationRevision.findOne({
        ...opts,
        where: {
          association_id: a.associationId,
          property_id: propertyId,
          concern_id: c.id,
          revision: a.revision,
        },
      });
      if (rev) entries.push({ ...a, revisionId: rev.id });
    }
    for (const a of entries.filter(
      (r) => r.kind === "observation" && !r.disputed,
    ))
      choices.push({
        id: a.revisionId,
        concernId: c.id,
        legacy: a.workflow.find((t) => t.taskId === task.id).quoteRequests,
        assertion: a.assertion,
        records: entries.filter((r) => r.kind !== "observation"),
      });
  }
  return choices;
}
async function context(principalId, propertyId, taskId, transaction) {
  check(
    [principalId, propertyId, taskId].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ),
    unavailable,
    404,
  );
  const auth = { principalId, propertyId, transaction, lock: true },
    opts = { transaction, lock: transaction.LOCK.UPDATE };
  const rel = await resolver.resolveAccess(auth);
  check(
    ["owner", "seller"].includes(rel.relationship_type) &&
      ["manage", "admin"].includes(rel.permission_level),
    unavailable,
    404,
  );
  const task = await PropertyTask.findOne({
    ...opts,
    where: {
      id: taskId,
      property_id: propertyId,
      assigned_user_id: principalId,
      source_type: "manual",
      source_model: "EvidenceSource",
    },
  });
  const access = require("./propertyContextSourceAccess")(
    principalId,
    propertyId,
    { transaction },
  );
  check(task, unavailable, 404);
  await access.prepare([task], "task");
  check(await access.task(task), unavailable, 404);
  const sources = new Map();
  async function evidence(sourceId) {
    if (!sourceId) return null;
    if (!sources.has(sourceId))
      sources.set(
        sourceId,
        await resolver.resolveSource({ ...auth, sourceId }),
      );
    return sources.get(sourceId);
  }
  const source = await evidence(task.source_id),
    passage = locator(source);
  const choices = await reviewed(principalId, propertyId, task, opts);
  const models = require("../models/maintenance")(db);
  const owner = {
    property_id: propertyId,
    actor_user_id: principalId,
    relationship_id: rel.id,
  };
  const rows = (table, where) =>
    models[table].findAll({
      ...opts,
      where: { ...owner, ...where },
      order: [["id", "ASC"]],
      raw: true,
    });
  const link = last(await rows("concern_task_links", { task_id: taskId }));
  const choice = choices.find((c) => c.id === link?.association_revision_id);
  check(!link || choice, unavailable, 409);
  const query = {
    property_id: propertyId,
    created_by_user_id: principalId,
    task_id: taskId,
    source_cycle: "works:" + rel.id,
  };
  const req = await QuoteRequest.findOne({ ...opts, where: query });
  const snapshot = structuredClone(
    req?.evidence_snapshot || { passage, receipts: {} },
  );
  check(
    !req ||
      (choice &&
        snapshot.link === link.id &&
        require("node:util").isDeepStrictEqual(snapshot.passage, passage)),
    unavailable,
    409,
  );
  const state = {
    passage,
    text: source.text,
    choices: choices.map(({ id, assertion, concernId }) => ({
      id,
      assertion,
      concernId,
    })),
    legacy: (choice || choices[0])?.legacy || [],
    selected: choice?.id,
    records: choice?.records || [],
    version: Object.keys(snapshot.receipts).length,
    today: new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/London",
    }).format(new Date()),
  };
  return {
    principalId,
    propertyId,
    task,
    transaction,
    opts,
    auth,
    rel,
    owner,
    models,
    rows,
    query,
    req,
    snapshot,
    state,
    evidence,
    choice,
  };
}
async function load(ctx) {
  const { req, rows, opts, state, evidence, owner } = ctx;
  if (!req) return;
  const q = { quote_request_id: req.id };
  state.requests = await rows("quote_request_revisions", q);
  state.status = req.status;
  state.deliveries = await QuoteDispatch.findAll({
    ...opts,
    where: q,
    order: [["id", "ASC"]],
    raw: true,
  });
  state.quotes = await rows("quotation_versions", q);
  state.decisions = await rows("quote_decisions", {
    quotation_version_id: state.quotes.map((x) => x.id),
  });
  state.orders = await rows("work_orders", {
    decision_id: state.decisions.map((x) => x.id),
  });
  for (const o of state.orders) {
    const scope = { work_order_id: o.id };
    o.events = await rows("work_order_events", scope);
    o.visits = await rows("work_visits", scope);
    for (const v of o.visits)
      v.events = await rows("work_visit_events", { visit_id: v.id });
    o.links = await rows("work_evidence_links", scope);
    o.invoices = await rows("work_invoices", scope);
    o.payments = await rows("payment_records", scope);
    o.allocations = await rows("payment_allocations", scope);
    o.reminder = await PropertyTask.findOne({
      ...opts,
      where: {
        property_id: owner.property_id,
        assigned_user_id: owner.actor_user_id,
        generation_key: "work-check:" + o.id,
      },
      attributes: ["id", "due_date", "status"],
      raw: true,
    });
  }
  for (const row of [
    ...state.quotes,
    ...state.orders.flatMap((o) => [...o.invoices, ...o.payments]),
  ])
    if (row.evidence_source_id) {
      try {
        row.unavailable =
          ctx.snapshot.sources?.[row.evidence_source_id] !==
          signature(await evidence(row.evidence_source_id));
      } catch (e) {
        if (!(e instanceof ContractError)) throw e;
        row.unavailable = true;
      }
    }
}
async function project(ctx) {
  const { state, opts, propertyId, evidence, principalId } = ctx;
  state.sources = [];
  const docs = await EvidenceSource.findAll({
    ...opts,
    where: { property_id: propertyId, source_type: "user_document" },
    attributes: ["id", "locator"],
  });
  for (const doc of docs.filter((d) => d.locator)) {
    try {
      const s = await evidence(doc.id);
      state.sources.push({
        id: s.id,
        name: s.documentName,
        page: s.page,
        text: s.text,
        date: s.sourceDate,
        passage: locator(s),
      });
    } catch (e) {
      if (!(e instanceof ContractError)) throw e;
    }
  }
  const links = await PropertyDocument.findAll({
    ...opts,
    where: { property_id: propertyId, is_active: true },
  });
  state.documents = await UserDocument.findAll({
    ...opts,
    where: {
      user_id: principalId,
      id: links.map((l) => l.user_document_id),
      is_active: true,
      file_type: ".pdf",
    },
    attributes: ["id", "name"],
    raw: true,
  });
  if (!ctx.req) return state;
  state.itemVisits = [];
  const items = await HomeItem.findAll({
    ...opts,
    where: {
      property_id: propertyId,
      created_by_user_id: principalId,
      archived: false,
    },
  });
  const household = require("./propertyHouseholdAccess")(
    {
      ...require("../models"),
      Audience: require("../models/homeHandover").Audience,
      LegacyAccess: require("../models/homeHandover").LegacyAccess,
    },
    principalId,
    propertyId,
    opts,
  );
  await household.prepare(items, "HomeItem");
  for (const item of items)
    if (await household.shared(item, "HomeItem")) {
      const visits = new Map(
        (item.record.history || [])
          .filter((e) => e.visitId)
          .map((e) => [e.visitId, e]),
      );
      for (const e of visits.values())
        state.itemVisits.push({
          itemId: item.id,
          itemVisitId: e.visitId,
          date: e.date,
          status: e.status,
        });
    }

  const hidden = new Set(
    state.quotes.filter((q) => q.unavailable).map((q) => q.id),
  );
  state.quotes = state.quotes.map((q) =>
    q.unavailable ? { id: q.id, version: q.version, unavailable: true } : q,
  );
  state.orders = state.orders.map((o) => {
    if (hidden.has(o.agreed_terms.quoteId))
      return { id: o.id, unavailable: true };
    const totals = balances(o);
    return {
      ...o,
      links: o.links.map((l) => ({
        visitId: l.visit_id,
        record:
          state.records.find(
            (a) => a.revisionId === l.association_revision_id,
          ) || null,
      })),
      invoices: o.invoices.map((i) =>
        i.unavailable
          ? { id: i.id, unavailable: true }
          : { ...i, ...totals.get(i.id) },
      ),
      payments: o.payments.map((p) =>
        p.unavailable ? { id: p.id, unavailable: true } : p,
      ),
      allocations: undefined,
    };
  });
  state.decisions = state.decisions.filter(
    (d) => !hidden.has(d.quotation_version_id),
  );
  return JSON.parse(
    JSON.stringify(state, (k, v) =>
      [
        "relationship_id",
        "actor_user_id",
        "request_key",
        "private_source",
      ].includes(k)
        ? undefined
        : v,
    ),
  );
}
async function apply(ctx, b) {
  const {
    state: s,
    snapshot,
    opts,
    owner,
    task,
    choice,
    rel,
    principalId,
  } = ctx;
  const { action } = b,
    now = new Date();
  const add = (table, data) =>
    ctx.models[table].create(
      { ...owner, request_key: b.key, recorded_at: now, ...data },
      { transaction: ctx.transaction },
    );
  const attach = async (id) => {
    if (!id) return null;
    const src = await ctx.evidence(id);
    snapshot.sources ??= {};
    const stamp = signature(src);
    check(
      !snapshot.sources[id] || snapshot.sources[id] === stamp,
      unavailable,
      409,
    );
    if (action === "payment") {
      // A second selection of the same receipt must not pay another invoice.
      const candidates = await EvidenceSource.findAll({
        ...opts,
        where: {
          property_id: ctx.propertyId,
          user_document_id: src.documentId,
          page_number: src.page,
        },
        attributes: ["id"],
      });
      const uses = await ctx.rows("payment_records", {
        evidence_source_id: candidates.map((x) => x.id),
      });
      check(
        uses.every(
          (p) =>
            p.work_order_id === b.orderId &&
            p.provider_reference.toLowerCase() ===
              str(b.reference, 120).toLowerCase(),
        ),
        "This receipt page already supports a payment.",
        409,
      );
    }
    snapshot.sources[id] = stamp;
    return id;
  };
  const req = ctx.req,
    current = last(s.requests || []),
    quote = last(s.quotes || []),
    order = last(s.orders || []);
  const update = (fields) =>
    req.update(fields, { transaction: ctx.transaction });
  const unlocked = req?.status !== "ambiguous";
  check(
    unlocked || action === "reconcile",
    "Check the unknown delivery before continuing.",
    409,
  );
  if (action === "draft" || action === "approve") {
    const approve = action === "approve";
    if (!req) {
      const match = s.choices.find((c) => c.id === b.selection);
      check(match && !approve, "Choose the reviewed observation.");
      const link = await add("concern_task_links", {
        task_id: task.id,
        concern_id: match.concernId,
        association_revision_id: match.id,
      });
      snapshot.link = link.id;
    } else check(b.selection === choice.id, "Check the selected concern.", 409);
    if (approve)
      check(
        req.status === "draft" && b.revision === current.revision,
        "Review the latest draft.",
        409,
      );
    const recipient = approve
      ? current.recipient_snapshot
      : { name: str(b.name, 180), email: str(b.email, 254).toLowerCase() };
    check(
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.email),
      "Enter a valid contact email.",
    );
    const contactId = approve
      ? current.provider_contact_id
      : (
          await add("provider_contacts", {
            name: recipient.name,
            contact_method: { email: recipient.email },
          })
        ).id;
    const payload = approve
      ? current.outbound_payload
      : {
          recipient,
          message: str(b.message),
          ...(b.include === true ? { observation: s.text } : {}),
        };
    const revision = (current?.revision || 0) + 1;
    const fields = {
      recipient_name: recipient.name,
      recipient_email: recipient.email,
      scope: payload.message,
      revision,
      status: approve ? "approved" : "draft",
      approved_revision: approve ? revision : null,
      approved_at: approve ? now : null,
      approved_by_user_id: approve ? principalId : null,
    };
    if (req) await update(fields);
    else
      ctx.req = await QuoteRequest.create(
        {
          ...ctx.query,
          ...fields,
          source_kind: "works",
          evidence_source_id: task.source_id,
          evidence_snapshot: snapshot,
        },
        opts,
      );
    return add("quote_request_revisions", {
      quote_request_id: ctx.req.id,
      revision,
      provider_contact_id: contactId,
      recipient_snapshot: recipient,
      scope: payload.message,
      private_source: s.passage,
      outbound_payload: payload,
      approved_at: fields.approved_at,
      approved_by_user_id: fields.approved_by_user_id,
      approval_purpose: approve ? "simulate_request" : null,
    });
  }
  check(req, "Save the request first.");
  const delivery = last(s.deliveries);
  if (action === "source") {
    const survey = require("./surveyPassageService");
    const link = await survey.findActiveLink(
      ctx.propertyId,
      b.documentId,
      opts,
    );
    check(link, unavailable, 404);
    const page = await survey.getPage(principalId, b.documentId, b.page, opts);
    check(
      page.text.trim() && page.text.length <= 2000,
      "Select a short supporting PDF page.",
    );
    const existing = await EvidenceSource.findAll({
      ...opts,
      where: {
        property_id: ctx.propertyId,
        property_document_id: link.id,
        user_document_id: b.documentId,
        page_number: b.page,
        source_access: "private_document",
      },
    });
    if (
      existing.some(
        (e) =>
          e.locator?.digest === page.digest &&
          e.locator.start === 0 &&
          e.locator.end === page.text.length &&
          e.source_date === day(b.date, true),
      )
    )
      return;
    return require("./propertyFactService").createEvidenceSource(
      principalId,
      ctx.propertyId,
      {
        propertyDocumentId: link.id,
        pageNumber: b.page,
        sourceDate: day(b.date, true),
        locator: { digest: page.digest, start: 0, end: page.text.length },
      },
      opts,
    );
  }
  if (action === "dispatch") {
    check(
      ["approved", "failed"].includes(req.status) &&
        current.approved_by_user_id === principalId &&
        b.revision === current.revision,
      "Approve the current preview first.",
      409,
    );
    const outcome = choose(b.outcome, ["sent", "ambiguous", "failed"]);
    await QuoteDispatch.create(
      {
        quote_request_id: req.id,
        request_key: b.key,
        revision: current.revision,
        outcome,
        payload: current.outbound_payload,
      },
      opts,
    );
    return update({ status: outcome });
  }
  if (action === "reconcile") {
    check(
      !unlocked && delivery.id === b.deliveryId,
      "Check the latest attempt.",
      409,
    );
    const status = choose(b.outcome, ["sent", "failed"]);
    await QuoteDispatch.update(
      { reconciled_outcome: status, reconciled_at: now },
      { where: { id: delivery.id }, transaction: ctx.transaction },
    );
    return update({ status });
  }
  if (action === "quote") {
    check(
      b.providerId === current.provider_contact_id &&
        b.revision === current.revision,
      "Check the provider and request.",
      409,
    );
    const sent =
      req.status === "sent" && delivery?.revision === current.revision;
    const synthetic = b.synthetic === true;
    check(!synthetic || sent, "Simulate delivery first.");
    const ref = str(b.reference, 191);
    check(
      !s.quotes.some(
        (q) =>
          q.provider_snapshot.email === current.recipient_snapshot.email &&
          q.external_reference.toLowerCase() === ref.toLowerCase(),
      ),
      "This reply is already recorded. Use a distinct revision reference.",
      409,
    );
    const issued = day(b.issued, true),
      valid = day(b.valid, true);
    check(
      (!issued || issued <= s.today) && (!issued || !valid || issued <= valid),
      "Check the issue and expiry dates.",
    );
    return add("quotation_versions", {
      quote_request_id: req.id,
      request_revision: current.revision,
      version: s.quotes.length + 1,
      provider_snapshot: current.recipient_snapshot,
      dispatch_id: synthetic ? delivery.id : null,
      external_reference: ref,
      origin: synthetic ? "synthetic" : "owner_recorded",
      evidence_source_id: await attach(b.sourceId),
      scope: str(b.scope),
      exclusions: b.exclusions ? str(b.exclusions) : null,
      vat_statement: b.vat ? str(b.vat, 255) : null,
      amount: amount(b.amount),
      currency: choose(b.currency, ["GBP", "EUR", "USD"]),
      issued_on: issued,
      valid_until: valid,
      supersedes_id: quote?.id,
    });
  }
  if (action === "decision") {
    check(
      quote &&
        !quote.unavailable &&
        b.quoteId === quote.id &&
        quote.request_revision === current.revision &&
        !s.decisions.some((d) => d.quotation_version_id === quote.id),
      "This proposal is no longer current.",
      409,
    );
    const date = day(b.date);
    check(
      date <= s.today &&
        (!quote.issued_on || date >= quote.issued_on) &&
        (!quote.valid_until || date <= quote.valid_until),
      "The decision must fall within the quotation dates and cannot be in the future.",
    );
    const decision = choose(b.decision, ["accepted", "declined"]),
      basis = str(b.basis);
    const d = await add("quote_decisions", {
      quotation_version_id: quote.id,
      decision,
      decided_at: new Date(date + "T12:00:00Z"),
      capacity: rel.relationship_type,
      basis,
    });
    if (decision === "declined") return;
    const o = await add("work_orders", {
      concern_id: choice.concernId,
      decision_id: d.id,
      decision,
      agreed_terms: {
        quoteId: quote.id,
        scope: quote.scope,
        exclusions: quote.exclusions,
        vat: quote.vat_statement,
        origin: quote.origin,
      },
      provider_snapshot: quote.provider_snapshot,
      amount: quote.amount,
      currency: quote.currency,
      supersedes_id: order?.id,
    });
    return add("work_order_events", {
      work_order_id: o.id,
      revision: 1,
      state: "authorised",
      effective_on: date,
      basis,
    });
  }
  const target = s.orders.find((o) => o.id === b.orderId);
  check(
    target &&
      !s.quotes.find((q) => q.id === target.agreed_terms.quoteId)?.unavailable,
    "Check the order.",
    409,
  );
  const work_order_id = target.id;
  if (["invoice", "payment"].includes(action))
    return financial(target, b, add, attach, s.today);
  check(
    order === target && last(order.events).state !== "cancelled",
    "This order is no longer active.",
    409,
  );
  const visit = b.visitId ? order.visits.find((v) => v.id === b.visitId) : null;
  check(!b.visitId || visit, "Check the visit.");
  if (action === "work") {
    check(
      !["scope", "amount", "currency", "exclusions", "provider"].some((k) =>
        Object.hasOwn(b, k),
      ),
      "Record a new quotation and decision to vary the authorised work.",
      409,
    );
    const state = choose(b.state, [
      "in_progress",
      "partial",
      "reported_complete",
      "cancelled",
    ]);
    const date = day(b.date);
    check(
      date >= order.events[0].effective_on && date <= s.today,
      "Check the work date.",
    );
    return add("work_order_events", {
      work_order_id,
      state,
      revision: order.events.length + 1,
      effective_on: date,
      basis: str(b.basis),
    });
  }
  if (action === "evidence") {
    const record = s.records.find((r) => r.revisionId === b.recordId);
    check(
      record &&
        !record.disputed &&
        !order.links.some(
          (l) => l.association_revision_id === record.revisionId,
        ),
      "Choose a current, confirmed work or inspection record.",
      409,
    );
    return add("work_evidence_links", {
      work_order_id,
      concern_id: choice.concernId,
      visit_id: visit?.id,
      association_revision_id: record.revisionId,
    });
  }
  if (action === "check") {
    const due_date = day(b.date);
    if (order.reminder) {
      check(order.reminder.status === "open", "This check is already closed.");
      return PropertyTask.update(
        { due_date },
        { where: { id: order.reminder.id }, transaction: ctx.transaction },
      );
    }
    return PropertyTask.create(
      {
        property_id: ctx.propertyId,
        assigned_user_id: principalId,
        task_type: "known_issue_follow_up",
        source_type: "manual",
        generation_key: "work-check:" + order.id,
        title: "Check the repair",
        due_date,
      },
      opts,
    );
  }
  check(action === "visit", "Choose a repair action.");
  check(!b.itemVisitId || b.itemId, "Select the item for this service visit.");
  const state = choose(b.state, [
    "proposed",
    "confirmed",
    "rescheduled",
    "cancelled",
    "missed",
    "attended",
  ]);
  const prior = visit && last(visit.events);
  check(
    !prior || !["cancelled", "missed", "attended"].includes(prior.state),
    "This visit has ended.",
    409,
  );
  check(
    prior || ["proposed", "confirmed", "attended", "missed"].includes(state),
    "Select a visit first.",
  );
  const date = day(b.date);
  check(
    date >= order.events[0].effective_on &&
      (!["attended", "missed"].includes(state) || date <= s.today),
    "Check the visit date.",
  );
  if (b.itemId) {
    await project(ctx);
    check(
      !visit &&
        s.itemVisits.some(
          (e) => e.itemId === b.itemId && e.itemVisitId === b.itemVisitId,
        ),
      "Choose an existing service visit.",
    );
  }
  const id =
    visit?.id ||
    (
      await add("work_visits", {
        work_order_id,
        home_item_id: b.itemId || null,
        item_visit_id: b.itemId ? b.itemVisitId : null,
      })
    ).id;
  return add("work_visit_events", {
    visit_id: id,
    revision: (prior?.revision || 0) + 1,
    state,
    scheduled_on: date,
    time_zone: "Europe/London",
    basis: str(b.basis),
  });
}
module.exports = async function repairWorkflow(user, home, task, body) {
  return db.transaction(async (transaction) => {
    const ctx = await context(user, home, task, transaction);
    await load(ctx);
    if (!body) return project(ctx);
    check(
      typeof body.key === "string" && /^[a-f0-9-]{36}$/i.test(body.key),
      "A retry key is required.",
    );
    const digest = hash(body),
      receipts = ctx.snapshot.receipts;
    if (receipts[body.key]) {
      check(
        receipts[body.key] === digest,
        "This retry key has already been used.",
        409,
      );
      return project(ctx);
    }
    check(
      ctx.state.version === body.version,
      "The repair changed. Reload before continuing.",
      409,
    );
    await apply(ctx, body);
    // Keep only request digests in the private request envelope. Every command,
    // including reconciliation and reminder changes, commits with its receipt.
    receipts[body.key] = digest;
    ctx.req.changed("evidence_snapshot", true);
    await ctx.req.update({ evidence_snapshot: ctx.snapshot }, { transaction });
    const fresh = await context(user, home, task, transaction);
    await load(fresh);
    return project(fresh);
  });
};
