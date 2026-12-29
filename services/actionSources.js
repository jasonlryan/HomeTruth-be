"use strict";
const { digest, route, version } = require("./recommendationPolicy");
const db = require("../config/database");
const models = require("../models");
const { QueryTypes } = require("sequelize");
const handover = require("./homeHandoverService");
const items = require("./homeItemService")({
  Item: require("../models/homeItem"),
  Evidence: require("../models/homeItemEvidence"),
  Person: models.PropertyPerson,
  Document: models.UserDocument,
  PropertyDocument: models.PropertyDocument,
  Task: models.PropertyTask,
  db,
});
const query = (transaction, sql, ...replacements) =>
  db.query(sql, { transaction, replacements, type: QueryTypes.SELECT });
const { annual, reject } = require("./actionPolicy");
const id = (x) => (Number.isSafeInteger(x) && x > 0 ? x : reject());
const signals = {
  comparison: ["Personal", "alternatives", "comparable"],
  claim: ["Personal", "missing evidence", "claim valid"],
  preference: ["Personal", "transfer proposed", "target authorised"],
  transfer: ["Home", "due date unknown", "field accepted"],
  item: ["Home", "recurring care", "subject matched"],
  event: ["Home", "unconfirmed event", "source bound"],
  plan: ["Home", "goal recorded", "plan private"],
  aggregate: ["Programme", "metric changed", "aggregate permitted"],
};
function candidate(origin, reference, revision, title, why, values = {}) {
  const [scope, signal, guard] = signals[origin];
  const target = route({
    origin,
    scope,
    signal,
    qualifiers: [guard],
    current: true,
    readable: true,
    authorised: true,
  });
  if (!target) reject();
  return {
    origin,
    scope,
    signal,
    reference,
    revision: digest(revision),
    title,
    why,
    ...target,
    values,
  };
}
async function discover(user, input, tx) {
  const result = [],
    notes = [];
  const { area } = input;
  const q = (s, ...args) => query(tx, s, ...args);
  let home = null,
    auth = null,
    grant = null;
  if (area === "shortlist") {
    const rows = (
      await q(
        "SELECT * FROM bookmarked_listings WHERE user_id=? ORDER BY id FOR UPDATE",
        user,
      )
    ).filter((x) => !x.property_details?.removedFromShortlist);
    if (rows.length > 50) reject("Choose a smaller shortlist.", 422);
    if (rows.length < 2)
      notes.push("Save two listings to compare their annual service charges.");
    for (let i = 0; i < rows.length; i++)
      for (const b of rows.slice(i + 1)) {
        const a = rows[i];
        if (a.property_id === b.property_id) continue;
        const pair = [a, b].map((x) => ({
          id: x.id,
          label: String(x.property_details?.title || x.property_id).slice(
            0,
            100,
          ),
          charge: annual(x.property_details),
        }));
        if (pair.some((x) => x.charge == null)) {
          notes.push(
            "Confirm annual GBP service charges for " +
              pair.map((x) => x.label).join(" and ") +
              ".",
          );
          continue;
        }
        result.push(
          candidate(
            "comparison",
            [a.id, b.id],
            [a, b],
            "Choose between saved listings",
            pair
              .map((x) => x.label + " · £" + x.charge + " per year")
              .join(" / "),
            { pair },
          ),
        );
      }
  } else if (area === "exchange") {
    if (
      typeof input.conversation !== "string" ||
      !input.conversation.startsWith("guest_")
    )
      reject();
    const rows = await q(
      "SELECT h.id,h.userMessage,h.assistantReply FROM chat_histories h JOIN guest_chat_claims g ON g.conversation_id=h.conversation_id AND g.user_id=h.user_id WHERE h.user_id=? AND h.conversation_id=? AND h.property_id IS NULL ORDER BY h.id FOR UPDATE",
      user,
      input.conversation,
    );
    for (const x of rows)
      if (
        /servic(e|ed|ing)/i.test(x.userMessage) &&
        /unknown|not (available|known|recorded|provided)|cannot|can’t|can't|no (record|date|evidence)|don't (have|know)|do not (have|know)|unable to|missing/i.test(
          x.assistantReply,
        )
      )
        result.push(
          candidate(
            "claim",
            x.id,
            x,
            "Request the missing service record",
            x.userMessage + " — " + x.assistantReply,
            { conversation: input.conversation },
          ),
        );
  } else if (area === "programme") {
    const programme = id(input.programme),
      campaign = id(input.campaign);
    const [g] = await q(
      "SELECT id,granted_at FROM partner_programme_accesses WHERE user_id=? AND partner_programme_id=? AND status='active' AND access_role='programme_manager' AND revoked_at IS NULL FOR UPDATE",
      user,
      programme,
    );
    if (!g) reject();
    grant = g.id;
    const report = await require("./partnerEvidenceService").report(
      user,
      programme,
      { campaignId: String(campaign), month: input.month },
      false,
      true,
    );
    for (const group of report.partitions || []) {
      if (group.campaign.id !== campaign || group.state !== "available")
        continue;
      for (const metric of group.metrics.filter(
        (m) => m.state === "measured" && m.count > 0,
      )) {
        const def = report.definitions.metrics.find(
          (m) => m.key === metric.key,
        );
        if (!def) continue;
        result.push(
          candidate(
            "aggregate",
            [programme, campaign, report.month, metric.key],
            [
              g,
              group.campaign,
              metric,
              report.definitions.version,
              group.eligibleParticipants,
            ],
            "Investigate " + def.label,
            group.campaign.name +
              " · " +
              report.month +
              " · " +
              report.definitions.version +
              " · " +
              metric.rate +
              "% · " +
              def.definition,
          ),
        );
      }
    }
    if (!result.length) notes.push("No reportable group for this period.");
  } else if (area === "home") {
    home = id(input.home);
    auth = await require("./propertyTaskService").reviewAuthority(
      user,
      home,
      tx,
    );
    const plans = await q(
      "SELECT * FROM private_home_plans WHERE property_id=? AND user_id=? AND relationship_id=? FOR UPDATE",
      home,
      user,
      auth.id,
    );
    for (const plan of plans)
      result.push(
        candidate(
          "plan",
          plan.id,
          plan,
          "Prepare a private project brief",
          plan.text,
        ),
      );
    const offers = await q(
      "SELECT id FROM home_handovers WHERE recipient_user_id=? AND property_id=? AND recipient_relationship_id=? AND status='accepted' FOR UPDATE",
      user,
      home,
      auth.id,
    );
    for (const { id: offer } of offers) {
      const receipt = await handover.read(user, home, offer, tx).catch((e) => {
        if ([403, 404].includes(e.statusCode)) return null;
        throw e;
      });
      for (const f of receipt?.fields || [])
        if (
          f.kind === "care" &&
          typeof f.value === "string" &&
          /servic|maintenan|inspect/i.test(f.value)
        )
          result.push(
            candidate(
              "transfer",
              [offer, f.id],
              f,
              "Check the service record in your first week",
              f.value + " · revision " + f.revision,
            ),
          );
    }
    const visible = await items.list(user, home);
    for (const item of visible) {
      if (!item.record?.identity) continue;
      const [locked] = await q(
        "SELECT version FROM home_items WHERE id=? AND property_id=? AND archived=0 FOR UPDATE",
        item.id,
        home,
      );
      if (!locked || locked.version !== item.version) reject();
      const links = await q(
        "SELECT id,created_at FROM home_item_evidence WHERE item_id=? FOR UPDATE",
        item.id,
      );
      if (!links.length) continue;
      const full = await items.get(user, home, item.id);
      const label = String(
        item.record.name || item.record.identity.model || "Equipment",
      ).slice(0, 85);
      const manuals = full.evidence.filter(
        (x) =>
          x.role === "manual" &&
          x.matchStatus === "user_confirmed" &&
          x.exactModel &&
          x.hasText,
      );
      if (manuals.length === 1) {
        const m = manuals[0];
        const [doc] = await q(
          "SELECT id,text_content,updated_at FROM userDocuments WHERE id=? AND user_id=? AND is_active=1 AND status='ready' FOR UPDATE",
          m.documentId,
          user,
        );
        const line = doc?.text_content
          ?.split(/[.\n]/)
          .find(
            (l) =>
              /\bfilters?\b/i.test(l) &&
              /\b(clean|rinse|replace|wash|check)\b/i.test(l) &&
              !/\b(not|never|avoid|cannot|mustn.t|don.t|no)\b/i.test(l),
          );
        if (line)
          result.push(
            candidate(
              "item",
              [item.id, m.id],
              [item.record.identity, m, doc],
              "Schedule filter care for " + label,
              m.name +
                " · " +
                item.record.identity.model +
                " · " +
                line.trim().slice(0, 240),
              { itemId: item.id, manual: m.documentId },
            ),
          );
      } else if (full.evidence.some((e) => e.role === "manual"))
        notes.push("Confirm a single matching manual for " + label + ".");
      if (full.deviceJourney?.status === "requires_attention")
        for (const event of full.deviceJourney?.events || [])
          if (
            event.type === "suspected_leak_alert" &&
            event.source.state === "available"
          )
            result.push(
              candidate(
                "event",
                [item.id, event.id],
                [item.record.identity, event],
                "Check a simulated alert for " + label,
                "Simulated · " +
                  event.occurredAt +
                  " · " +
                  event.summary +
                  " No damage confirmed.",
                {
                  itemId: item.id,
                  occurredAt: event.occurredAt,
                  receivedAt: links.find(
                    (l) => l.id === event.source.evidenceId,
                  )?.created_at,
                },
              ),
            );
    }
    const [prefs] = await q(
      "SELECT communication_tone,communication_style FROM profile_preferences WHERE user_id=? AND use_profile_personalization=1 FOR UPDATE",
      user,
    );
    const previous = await q(
      "SELECT id FROM property_people WHERE user_id=? AND property_id <> ? AND id < ? AND relationship_status IN ('active','ended') LIMIT 1",
      user,
      home,
      auth.id,
    );
    if (
      ["owner", "tenant", "buyer"].includes(auth.relationship_type) &&
      previous.length &&
      prefs &&
      (prefs.communication_tone || prefs.communication_style)
    )
      result.push(
        candidate(
          "preference",
          home,
          [prefs, auth.id, auth.access_revision],
          "Choose communication preferences for this home",
          "Only selected settings apply for 90 days. No history is copied.",
          { prefs },
        ),
      );
  } else reject();
  return {
    notes,
    auth,
    home,
    grant,
    result: result.map((c) => ({
      ...c,
      key: digest([
        user,
        version,
        c.origin,
        c.reference,
        c.revision,
        auth?.id,
        auth?.access_revision,
        grant,
      ]),
    })),
  };
}
module.exports = { discover, reject, query, candidate, annual };
