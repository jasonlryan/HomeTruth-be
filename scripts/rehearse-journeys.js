const assert = require("node:assert/strict"),
  { randomUUID: uuid } = require("node:crypto");
module.exports = async ({
  db,
  models: M,
  home,
  user,
  other,
  port,
  token,
  otherToken,
  programme: p,
  sign,
  call,
  source,
  review,
}) => {
  const uid = user.id,
    h = home.id;
  const sql = async (s, ...replacements) =>
    (await db.query(s, { replacements }))[0];
  const req = async (input, auth = token, status = 200) => {
    const response = await fetch(
      "http://127.0.0.1:" + port + "/api/action-review",
      {
        method: "POST",
        headers: { authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    const body = await response.json();
    assert.equal(
      response.status,
      status,
      JSON.stringify([input.area, input.decision, body.message]),
    );
    return body.data?.cards;
  };
  const [owner, seller] = await M.PropertyPerson.findAll({
    where: { property_id: h },
    order: [["id", "ASC"]],
  });
  const area = { area: "home", home: h },
    shortlist = { area: "shortlist" };
  for (const amount of [120, 240])
    await sql(
      "INSERT INTO bookmarked_listings(user_id,property_id,property_details,createdAt,updatedAt) VALUES(?,?,?,NOW(),NOW())",
      uid,
      uuid(),
      JSON.stringify({
        title: "Flat " + amount,
        currency: "GBP",
        annualServiceCharge: amount,
      }),
    );
  assert.equal((await req(shortlist, otherToken)).length, 0);
  const history = async (ctx, origin, details, auth = token) => {
    const find = (rows) => rows.find((c) => c.origin === origin);
    const card = find(await req(ctx, auth));
    assert(card, origin);
    await req(
      { ...ctx, key: card.key + "-stale", decision: "review" },
      auth,
      409,
    );
    assert.equal(
      (
        await sql(
          "SELECT COUNT(*) n FROM recommendations WHERE source_key=?",
          card.key,
        )
      )[0].n,
      0,
    );
    const review = find(
      await req({ ...ctx, key: card.key, decision: "review" }, auth),
    );
    assert.equal(review.status, "pending");
    assert.equal(
      (
        await sql(
          "SELECT id FROM approved_actions WHERE recommendation_id=?",
          review.id,
        )
      ).length,
      0,
    );
    const payload = {
      ...ctx,
      key: card.key,
      id: review.id,
      revision: review.revision,
      decision: "approve",
      details,
    };
    await req(payload, otherToken, origin === "preference" ? 404 : 409);
    const results = await Promise.all([req(payload, auth), req(payload, auth)]);
    assert.equal(find(results[0]).status, "approved");
    assert.equal(
      (
        await sql(
          "SELECT id FROM approved_actions WHERE recommendation_id=?",
          review.id,
        )
      ).length,
      1,
    );
    const read = async () => find(await req(ctx, auth));
    let current = await read();
    assert.equal(current.status, "approved");
    console.log(
      "PASS",
      origin,
      "approval race, replay, wrong actor and reload",
    );
    return async (decision, details = {}) => {
      if (decision)
        current = find(
          await req(
            {
              ...ctx,
              key: current.key,
              id: current.id,
              revision: current.revision,
              decision,
              details,
            },
            auth,
          ),
        );
      return current;
    };
  };
  const pair = (await req(shortlist))[0].values.pair;
  const comparison = await history(shortlist, "comparison", {
    choice: pair[0].id,
    reason: "Lower annual charge",
  });
  assert.equal((await comparison()).value.choice, pair[0].id);
  await req({ ...shortlist, bookmark: pair[1].id, decision: "discard" });
  assert.equal((await req(shortlist)).length, 0);
  const chat = async (path, data, auth, expected = 200) => {
    const res = await fetch(
      "http://127.0.0.1:" + port + "/api/ai_chat/" + path,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(auth ? { authorization: auth } : {}),
        },
        body: JSON.stringify(data),
      },
    );
    assert.equal(res.status, expected);
    return (await res.json()).data;
  };
  const message = "When was the boiler last serviced?";
  const initial = await chat("anonymous", { userMessage: message });
  assert.match(initial.reply, /date is unknown/);
  const claim = (auth, expected) =>
    chat(
      "claim-guest-session",
      { guest_session_id: initial.session_id },
      auth,
      expected,
    );
  await claim(null, 401);
  const guest = await claim(token);
  assert.equal((await claim(token)).conversation_id, guest.conversation_id);
  await claim(otherToken, 409);
  const [copy] = await sql(
    "SELECT userMessage,assistantReply FROM chat_histories WHERE user_id=? AND conversation_id=?",
    uid,
    guest.conversation_id,
  );
  assert.equal(copy.userMessage, message);
  assert.equal(copy.assistantReply, initial.reply);
  const expired = uuid();
  await M.GuestChatSession.create({
    session_id: expired,
    user_message: "Service?",
    assistant_reply: "Unknown",
    createdAt: new Date(1),
  });
  await assert.rejects(
    require("../services/guestChatClaim")(
      { db, ...M, Claim: require("../models/guestChatClaim") },
      { userId: uid, sessionId: expired },
    ),
    (e) => e.statusCode === 410,
  );
  const exchange = { area: "exchange", conversation: guest.conversation_id };
  const prompt = await history(exchange, "claim", {});
  assert.equal(
    (await prompt("save", { reply: "Record received" })).value.reply,
    "Record received",
  );
  assert.equal((await req(exchange, otherToken)).length, 0);
  const H = require("../services/homeHandoverService"),
    { Offer, OfferField } = require("../models/homeHandover");
  await H.savePlan(uid, h, {
    text: "Insulate the loft",
    idempotencyKey: uuid(),
  });
  const brief = await history(area, "plan", {
    scope: "Loft",
    priorities: "Insulation",
    budget: "private",
  });
  const preview = await brief("preview", { recipient: "Builder A" });
  assert(!JSON.stringify(preview.value.preview).includes("private"));
  await brief("share", { token: preview.token, confirm: true });
  const amended = await brief("save", {
    scope: "Walls",
    priorities: "Heat",
    budget: "revised",
  });
  assert.equal(amended.value.disclosures[0].scope, "Loft");
  const fields = await H.record(other.id, h, {
    care: "Check the service date",
    idempotencyKey: uuid(),
  });
  const offer = await Offer.create({
    property_id: h,
    sender_user_id: other.id,
    sender_relationship_id: seller.id,
    sender_relationship_version: String(seller.access_revision),
    recipient_user_id: uid,
    recipient_relationship_id: owner.id,
    recipient_relationship_version: String(owner.access_revision),
    accepted_at: new Date(),
    purpose: "home_handover",
    status: "accepted",
    expires_at: new Date(Date.now() + 86400000),
  });
  await OfferField.create({
    offer_id: offer.id,
    field_id: fields.fields[0].id,
  });
  const transfer = await history(area, "transfer", {});
  const tasks = await call("/tasks");
  assert.equal(tasks.status, 200);
  assert(JSON.stringify(tasks.body).includes("first week"));
  assert(
    !JSON.stringify(
      (await call("/tasks", "GET", null, otherToken)).body,
    ).includes("first week"),
  );
  assert.equal((await transfer("save")).value.date, null);
  await offer.update({ status: "withdrawn" });
  assert(!(await req(area)).some((c) => c.origin === "transfer"));
  const item = await require("../models/homeItem").create({
    property_id: h,
    created_by_user_id: uid,
    request_key: uuid(),
    record: {
      name: "Ventilator",
      identity: { brand: "North", model: "NW765" },
    },
  });
  const manual = await M.UserDocument.create({
    user_id: uid,
    name: "Instructions",
    status: "ready",
    file_path: "isolated",
    file_type: ".pdf",
    file_size: 300,
    text_content:
      "North NW765 user manual. Clean the filter every month. " +
      "Care instructions. ".repeat(45),
    chunks_count: 0,
  });
  const evidence = await require("../models/homeItemEvidence").create({
    item_id: item.id,
    user_document_id: manual.id,
    role: "manual",
    match_status: "different_model",
  });
  assert(!(await req(area)).some((c) => c.origin === "item"));
  await evidence.update({ match_status: "user_confirmed" });
  const reminder = await history(area, "item", { due: "2099-05-01" });
  assert.equal(
    (await reminder("save", { date: "2026-05-01", result: "Filter cleaned" }))
      .value.item,
    item.id,
  );
  await item.reload();
  assert.equal(item.record.history.at(-1).description, "Filter cleaned");
  await manual.update({ is_active: false });
  assert(!(await req(area)).some((c) => c.origin === "item"));
  await manual.update({ is_active: true });
  const events = ["installation", "suspected_leak_alert", "investigation"].map(
    (type, i) => ({
      id: uuid(),
      type,
      occurredAt: "2026-04-0" + (i + 1) + "T00:00:00Z",
      evidenceId: evidence.id,
      title: "Simulated event",
      summary: "Inspect the device",
    }),
  );
  const deviceJourney = {
    version: "device-journey-v1",
    synthetic: true,
    deviceKind: "water_leak_detector",
    outcome: "unresolved",
    events,
  };
  await item.update({ record: { ...item.record, deviceJourney } });
  const original = (await req(area)).find((x) => x.origin === "event");
  assert(original);
  for (const invalid of [
    [events[1], events[0], events[2]],
    events.map((e) => ({ ...e, evidenceId: 99999999 })),
  ]) {
    await item.update({
      record: {
        ...item.record,
        deviceJourney: { ...deviceJourney, events: invalid },
      },
    });
    assert(!(await req(area)).some((x) => x.origin === "event"));
  }
  await item.update({
    record: {
      ...item.record,
      deviceJourney: {
        ...deviceJourney,
        events: events.map((e) => ({ ...e, summary: "Correction" })),
      },
    },
  });
  await req({ ...area, key: original.key, decision: "review" }, token, 409);
  await item.update({ record: { ...item.record, deviceJourney } });
  const alert = await history(area, "event", {});
  assert.equal((await alert()).value.state, "suspected");
  const obs = await source("survey", null, "2026-04-14");
  const association = await call(
    "/concerns",
    "POST",
    review(obs, "observation", uuid(), {
      title: "A separate recorded observation",
    }),
  );
  assert.equal(association.status, 200);
  const observed = await alert("save", { observation: "Water visible" });
  assert.equal(observed.value.state, "observed");
  const confirm = await alert("confirm", {
    proof: "Owner inspection",
    association: observed.values.choices[0].id,
  });
  assert.equal(confirm.value.linked, true);
  assert.equal(
    (
      await sql(
        "SELECT id FROM concern_task_links WHERE task_id=?",
        confirm.taskId,
      )
    ).length,
    1,
  );
  assert.equal(
    (await alert("close", { result: "Test complete" })).value.state,
    "closed",
  );
  const next = await M.Property.create({
    property_type: "house",
    lifecycle_status: "active",
    source_type: "import",
    source_ref: uuid(),
    created_by_user_id: uid,
  });
  await sql(
    "INSERT INTO profile_preferences(user_id,communication_tone,communication_style,use_profile_personalization,createdAt,updatedAt) VALUES(?,'formal','bullet_points',1,NOW(),NOW()) ON DUPLICATE KEY UPDATE communication_tone='formal',use_profile_personalization=1",
    uid,
  );
  const move = { area: "home", home: next.id };
  const rel = await M.PropertyPerson.create({
    property_id: next.id,
    user_id: uid,
    relationship_type: "owner",
    relationship_status: "active",
    permission_level: "manage",
    source_type: "system",
  });
  const pref = await history(move, "preference", {
    communication_tone: true,
    confirm: true,
  });
  assert.deepEqual((await pref()).value.selected, {
    communication_tone: "formal",
  });
  const style = require("../services/actionReview").communication;
  assert.equal(await style(uid, next.id, rel), "formal");
  assert.equal((await pref("withdraw")).progress, "cancelled");
  assert.equal(await style(uid, next.id, rel), null);
  await rel.update({ relationship_status: "ended" });
  assert.equal(
    await M.PropertyTask.count({ where: { property_id: next.id } }),
    0,
  );
  const programme = {
    area: "programme",
    programme: p.programmeId,
    campaign: p.campaigns.measured,
    month: p.month,
  };
  const manager = sign(p.staff.programme_manager.id);
  for (const role of ["privacy_auditor", "analyst", "sponsor"])
    await req(programme, sign(p.staff[role].id), 409);
  assert.equal(
    (await req({ ...programme, campaign: p.campaigns.small }, manager)).length,
    0,
  );
  const metric = await history(
    programme,
    "aggregate",
    { reason: "Review engagement" },
    manager,
  );
  assert.equal(
    (await metric("save", { result: "Discuss at next review" })).progress,
    "completed",
  );
  await sql(
    "UPDATE consent_records SET status='withdrawn',withdrawn_at=NOW() WHERE partner_cohort_id IN (SELECT id FROM partner_cohorts WHERE partner_campaign_id=?) AND consent_scope='partner_reporting' LIMIT 1",
    p.campaigns.measured,
  );
  assert.equal((await req(programme, manager)).length, 0);
  await sql(
    "UPDATE partner_programme_accesses SET status='revoked',revoked_at=NOW() WHERE user_id=?",
    p.staff.programme_manager.id,
  );
  await req(programme, manager, 409);
  console.log("PASS eight source integrations");
};
