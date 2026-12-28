"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const mysql = require("mysql2/promise"),
  bcrypt = require("bcryptjs");
const D = require("../../services/devicePilotContract");
const directory = path.resolve(
  __dirname,
  "../../.investor-demo/projects/hometruth-investor-demo-kan25-20261210",
);
const env = require("dotenv").parse(
  fs.readFileSync(path.join(directory, "local.env")),
);
require("./target").assertDemoTarget(env);
assert.equal(
  env.COMPOSE_PROJECT_NAME,
  "hometruth-investor-demo-kan25-20261210",
);
assert.equal(env.DB_PORT, "3375");
const fixture = JSON.parse(
  fs.readFileSync(path.join(directory, "insurer-pack.json")),
);
assert(
  fixture.synthetic === true &&
    fixture.programmeKey === "kan25-insurer-preview-v1",
);
const uuid = (value) => {
  const s = crypto.createHash("sha256").update(value).digest("hex");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-a${s.slice(17, 20)}-${s.slice(20, 32)}`;
};
function pdf(lines) {
  const stream =
    "BT /F1 10 Tf 40 790 Td " +
    lines
      .map(
        (line, i) =>
          (i ? "0 -19 Td " : "") +
          "(" +
          line.replace(/([\\()])/g, "\\$1") +
          ") Tj",
      )
      .join("\n") +
    " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let output = "%PDF-1.4\n",
    offsets = [];
  objects.forEach((value, index) => {
    offsets.push(Buffer.byteLength(output));
    output += `${index + 1} 0 obj\n${value}\nendobj\n`;
  });
  const xref = Buffer.byteLength(output);
  output +=
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("") +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output);
}
async function seed() {
  const db = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
  });
  let added = 0;
  const sourceStats = { homes: 0, items: 0, documents: 0, observations: 0 };
  try {
    const [[target]] = await db.query("SELECT DATABASE() AS name");
    assert.equal(target.name, "hometruth_investor_demo");
    await db.beginTransaction();
    const [[programme]] = await db.execute(
      "SELECT * FROM partner_programmes WHERE id=? AND programme_key=? FOR UPDATE",
      [fixture.programmeId, fixture.programmeKey],
    );
    assert(programme);
    const [[partner]] = await db.execute("SELECT * FROM partners WHERE id=?", [
      programme.partner_id,
    ]);
    assert.equal(partner.name, "Harbour Mutual (Synthetic Demo)");
    assert.equal(partner.reporting_mode, "aggregate_only");
    async function ensure(table, where, values) {
      const keys = Object.keys(where),
        [rows] = await db.execute(
          "SELECT * FROM `" +
            table +
            "` WHERE " +
            keys.map((k) => "`" + k + "`=?").join(" AND ") +
            " FOR UPDATE",
          Object.values(where),
        );
      assert(rows.length <= 1, "Duplicate fixture " + table);
      if (rows.length) return rows[0];
      const data = { ...where, ...values },
        columns = Object.keys(data);
      const [result] = await db.execute(
        "INSERT INTO `" +
          table +
          "` (" +
          columns.map((k) => "`" + k + "`").join(",") +
          ") VALUES (" +
          columns.map(() => "?").join(",") +
          ")",
        Object.values(data).map((v) =>
          v && typeof v === "object" ? JSON.stringify(v) : v,
        ),
      );
      added++;
      return { ...data, id: result.insertId };
    }
    const first = "2026-11-01 12:00:00",
      last = "2026-11-30 12:00:00";
    const campaign = await ensure(
      "partner_campaigns",
      { partner_programme_id: programme.id, campaign_key: D.CAMPAIGN_KEY },
      {
        name: "LeakBot device operations (Synthetic Pilot)",
        status: "active",
        start_date: "2026-11-01",
        end_date: "2026-11-30",
        acquisition_config: { synthetic: true, version: D.VERSION },
        created_at: first,
        updated_at: first,
      },
    );
    const cohort = await ensure(
      "partner_cohorts",
      {
        partner_id: partner.id,
        partner_programme_id: programme.id,
        partner_campaign_id: campaign.id,
        cohort_key: D.CAMPAIGN_KEY,
      },
      {
        name: "Synthetic installed leak detector households",
        status: "active",
        reporting_level: "aggregate_only",
        target_size: 40,
        start_date: "2026-11-01",
        end_date: "2026-11-30",
        created_at: first,
        updated_at: first,
      },
    );
    async function itemSources(user, home, key, outcome, robin = false) {
      const month = robin ? "2026-12" : "2026-11",
        days = robin
          ? ["15", "17", "18", "19", "20"]
          : ["02", "10", "11", "12", "13"];
      const types =
        outcome === "no_alert"
          ? ["installation"]
          : outcome === "unresolved"
            ? ["installation", "suspected_leak_alert", "investigation"]
            : outcome === "no_leak_found"
              ? [
                  "installation",
                  "suspected_leak_alert",
                  "investigation",
                  "closure",
                ]
              : [
                  "installation",
                  "suspected_leak_alert",
                  "investigation",
                  "repair",
                  "closure",
                ];
      const observation = {
        version: D.VERSION,
        synthetic: true,
        fixtureKey: D.CAMPAIGN_KEY,
        outcome,
        installationCostPence: 7500,
        supportCostPence: 1000,
        investigationCostPence: outcome === "no_alert" ? 0 : 3000,
        repairCostPence: outcome === "repaired" ? 12000 : 0,
      };
      const record = {
        name: "LeakBot - synthetic demonstration",
        category: "device",
        room: "Incoming mains water pipe",
        identity: {
          brand: "LeakBot",
          model: "Synthetic demonstration scenario",
          method: "manual",
          source: "Synthetic fixture; no hardware or vendor connection",
        },
        history: [],
        notes:
          "Demonstration clamp-on incoming-mains detector. A possible continuous-flow alert cannot pinpoint a leak or automatically close a valve.",
      };
      const item = await ensure(
        "home_items",
        { property_id: home.id, request_key: uuid(key) },
        {
          created_by_user_id: user.id,
          record,
          version: 1,
          archived: 0,
          created_at: month + "-" + days[0] + " 12:00:00",
          updated_at: month + "-" + days[types.length - 1] + " 12:00:00",
        },
      );
      assert.equal(item.created_by_user_id, user.id);
      assert.equal(Number(item.archived), 0);
      const events = [];
      for (const type of types) {
        const typeIndex = [
            "installation",
            "suspected_leak_alert",
            "investigation",
            "repair",
            "closure",
          ].indexOf(type),
          occurredAt = month + "-" + days[typeIndex] + "T12:00:00.000Z";
        const id = uuid(key + ":" + type),
          title =
            type === "installation"
              ? "Installation on incoming mains"
              : type === "suspected_leak_alert"
                ? "Suspected continuous-flow alert"
                : type === "investigation"
                  ? "Plumber investigation"
                  : type === "repair"
                    ? "Plumber-recorded repair"
                    : "Investigation closure";
        const summary =
          type === "installation"
            ? "Synthetic installation record: LeakBot clamped onto incoming mains. No real hardware, vendor connection or live monitoring."
            : type === "suspected_leak_alert"
              ? "Synthetic possible continuous-flow/hidden-leak alert. It does not locate a fault or automatically close any valve."
              : type === "investigation"
                ? outcome === "no_leak_found"
                  ? "Synthetic plumber visit: no leak identified during this investigation. This is not classified as a false alarm."
                  : outcome === "unresolved"
                    ? "Synthetic investigation remains unresolved: further access and fault isolation are required. An operational follow-up owner must arrange the next step."
                    : "Synthetic plumber inspection located a leaking concealed copper elbow under the kitchen sink; the detector did not locate this fault."
                : type === "repair"
                  ? "Synthetic plumber repair record: replaced the leaking elbow and rechecked the repaired joint. This is a repair record, not a device effectiveness or claims-saving result."
                  : outcome === "no_leak_found"
                    ? "Synthetic investigation closed with no leak found at the visit. Reopen if a further concern is reported."
                    : "Synthetic closure record: plumber recheck recorded no further visible leak at the repaired joint. No prevented claim or long-term guarantee is asserted.";
        const costs = {
          installationCostPence: type === "installation" ? 7500 : 0,
          supportCostPence: type === "installation" ? 1000 : 0,
          investigationCostPence: type === "investigation" ? 3000 : 0,
          repairCostPence: type === "repair" ? 12000 : 0,
        };
        const name = key + "-" + type + ".pdf",
          file = path.join(directory, "storage", name);
        const lines = [
          "SYNTHETIC DEVICE EVIDENCE - NOT LIVE LEAKBOT DATA",
          title,
          occurredAt,
          ...summary.match(/.{1,85}(?:\s|$)|.{1,85}/g),
          "Simulated source spending (pence): " +
            Object.values(costs).join(" / "),
          "No insurance requirement, automatic shutoff or claims benefit is asserted.",
        ];
        const bytes = pdf(lines);
        if (fs.existsSync(file))
          assert(fs.readFileSync(file).equals(bytes), "Asset drift");
        else fs.writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
        const proof = { synthetic: true, eventId: id, type, occurredAt, costs };
        const doc = await ensure(
          "userDocuments",
          { user_id: user.id, name },
          {
            doc_type: "Synthetic leak detector " + type,
            status: "ready",
            category: "maintenance",
            file_path: file,
            file_type: ".pdf",
            file_size: bytes.length,
            text_content: lines.join("\n"),
            chunks_count: 0,
            ai_analysis: {
              dataset_id: D.CAMPAIGN_KEY,
              demo_only: true,
              deviceEvidence: proof,
            },
            is_active: 1,
            created_at: occurredAt.slice(0, 19).replace("T", " "),
            updated_at: occurredAt.slice(0, 19).replace("T", " "),
          },
        );
        assert.equal(doc.file_path, file);
        assert.equal(Number(doc.is_active), 1);
        const storedProof =
          typeof doc.ai_analysis === "string"
            ? JSON.parse(doc.ai_analysis)
            : doc.ai_analysis;
        assert.deepEqual(storedProof.deviceEvidence, proof);
        await ensure(
          "property_documents",
          { property_id: home.id, user_document_id: doc.id },
          {
            linked_by_user_id: user.id,
            document_role: "synthetic_device_" + type,
            relevance: "evidence",
            is_active: 1,
            created_at: first,
            updated_at: first,
          },
        );
        const link = await ensure(
          "home_item_evidence",
          { item_id: item.id, user_document_id: doc.id },
          {
            role: type === "repair" ? "repair" : "other",
            match_status: "user_confirmed",
            created_at: first,
            updated_at: first,
          },
        );
        assert.equal(link.match_status, "user_confirmed");
        events.push({
          id,
          type,
          occurredAt,
          title,
          summary,
          evidenceId: link.id,
          costs,
        });
        sourceStats.documents++;
      }
      const journey = {
        version: "device-journey-v1",
        synthetic: true,
        deviceKind: "water_leak_detector",
        outcome,
        events,
      };
      const complete = {
        ...record,
        deviceJourney: journey,
        ...(!robin ? { devicePilotObservation: observation } : {}),
      };
      const existing =
        typeof item.record === "string" ? JSON.parse(item.record) : item.record;
      if (existing.deviceJourney) {
        assert.deepEqual(existing, complete, "Refuse source journey drift");
      } else {
        await db.execute("UPDATE home_items SET record=? WHERE id=?", [
          JSON.stringify(complete),
          item.id,
        ]);
      }
      sourceStats.items++;
      return { item, observation };
    }
    const locked = await bcrypt.hash(
      crypto.randomBytes(48).toString("hex"),
      10,
    );
    for (let i = 0; i < 40; i++) {
      const key = D.CAMPAIGN_KEY + ":home:" + i,
        user = await ensure(
          "users",
          { email: `household.${i}.device.insurer.demo@example.invalid` },
          {
            first_name: "Synthetic",
            last_name: "Device household " + (i + 1),
            password: locked,
            role: "user",
            is_verified: 1,
            createdAt: first,
            updatedAt: first,
          },
        );
      assert.equal(user.role, "user");
      const home = await ensure(
        "properties",
        { source_ref: key },
        {
          property_type: i % 2 ? "flat" : "house",
          tenure: i % 2 ? "leasehold" : "freehold",
          lifecycle_status: "active",
          source_type: "system",
          created_by_user_id: user.id,
          created_at: first,
          updated_at: first,
        },
      );
      assert.equal(home.created_by_user_id, user.id);
      await ensure(
        "property_addresses",
        { property_id: home.id, is_current: 1 },
        {
          address_line_1: `${i + 1} Synthetic Device Pilot Lane`,
          town_city: "Brighton",
          country: "GB",
          source_type: "system",
          valid_from: "2026-11-01",
          created_at: first,
          updated_at: first,
        },
      );
      const owner = await ensure(
        "property_people",
        { property_id: home.id, user_id: user.id, relationship_type: "owner" },
        {
          permission_level: "admin",
          relationship_status: "active",
          is_primary: 1,
          source_type: "system",
          source_ref: key,
          start_date: "2026-11-01",
          verification_status: "unverified",
          created_at: first,
          updated_at: first,
        },
      );
      assert.equal(owner.permission_level, "admin");
      assert.equal(owner.relationship_status, "active");
      const member = await ensure(
        "cohort_members",
        { partner_cohort_id: cohort.id, user_id: user.id },
        {
          property_id: home.id,
          membership_status: "active",
          joined_at: first,
          created_at: first,
          updated_at: first,
        },
      );
      assert.equal(member.property_id, home.id);
      assert.equal(member.membership_status, "active");
      for (const [scope, type] of [
        ["hometruth_processing", "processing"],
        ["aggregate_analytics", "analytics"],
        ["partner_reporting", "reporting"],
      ]) {
        const consent = await ensure(
          "consent_records",
          {
            partner_id: partner.id,
            partner_cohort_id: cohort.id,
            cohort_member_id: member.id,
            user_id: user.id,
            consent_scope: scope,
            consent_version: "kan60-synthetic-v1",
          },
          {
            consent_type: type,
            status: "granted",
            granted_at: first,
            recorded_at: first,
            source_type: "system",
            source_ref: key,
            created_at: first,
            updated_at: first,
          },
        );
        assert.equal(
          consent.status,
          "granted",
          "Never restore withdrawn synthetic consent",
        );
      }
      const outcome =
        i < 20
          ? "no_alert"
          : i < 30
            ? "repaired"
            : i < 35
              ? "no_leak_found"
              : "unresolved";
      const { item, observation } = await itemSources(user, home, key, outcome);
      const event = await ensure(
        "pilot_events",
        {
          partner_programme_id: programme.id,
          cohort_member_id: member.id,
          event_name: D.EVENT,
        },
        {
          partner_id: partner.id,
          partner_campaign_id: campaign.id,
          partner_cohort_id: cohort.id,
          user_id: user.id,
          property_id: home.id,
          event_category: "system",
          source_type: "system",
          source_model: "HomeItem",
          source_id: item.id,
          consent_scope: "aggregate_analytics",
          partner_context_allowed: 1,
          metadata: observation,
          occurred_at: last,
          created_at: last,
          updated_at: last,
        },
      );
      assert.equal(event.source_id, item.id);
      assert.equal(event.property_id, home.id);
      assert.equal(event.partner_campaign_id, campaign.id);
      assert.equal(Number(event.partner_context_allowed), 1);
      const em =
        typeof event.metadata === "string"
          ? JSON.parse(event.metadata)
          : event.metadata;
      assert.deepEqual(em, observation);
      sourceStats.homes++;
      sourceStats.observations++;
    }
    const [[robin]] = await db.execute("SELECT id FROM users WHERE email=?", [
        fixture.homeownerEmail,
      ]),
      [[robinHome]] = await db.execute(
        "SELECT id FROM properties WHERE id=? AND source_ref=?",
        [fixture.propertyId, fixture.programmeKey],
      );
    assert(robin && robinHome);
    const [[owner]] = await db.execute(
      "SELECT id FROM property_people WHERE user_id=? AND property_id=? AND relationship_type='owner' AND relationship_status='active' AND permission_level='admin'",
      [robin.id, robinHome.id],
    );
    assert(owner);
    const robinSource = await itemSources(
      robin,
      robinHome,
      "kan60-robin",
      "repaired",
      true,
    );
    const entitlement =
      typeof programme.entitlement === "string"
        ? JSON.parse(programme.entitlement)
        : programme.entitlement;
    const reportingDefaults = { month: "2026-11", campaignKey: D.CAMPAIGN_KEY };
    if (!entitlement.reportingDefaults) {
      await db.execute(
        "UPDATE partner_programmes SET entitlement=? WHERE id=?",
        [JSON.stringify({ ...entitlement, reportingDefaults }), programme.id],
      );
      added++;
    } else
      assert.deepEqual(
        entitlement.reportingDefaults,
        reportingDefaults,
        "Refuse to overwrite another report default",
      );
    await db.commit();
    const publicState = {
      synthetic: true,
      programmeId: programme.id,
      campaignId: campaign.id,
      campaignKey: D.CAMPAIGN_KEY,
      month: "2026-11",
      robin: {
        propertyId: robinHome.id,
        itemId: robinSource.item.id,
        month: "2026-12",
      },
      sourceStats,
      added,
    };
    fs.writeFileSync(
      path.join(directory, "device-pilot-public.json"),
      JSON.stringify(publicState, null, 2) + "\n",
      { mode: 0o600 },
    );
    console.log(JSON.stringify(publicState));
  } catch (e) {
    await db.rollback();
    throw e;
  } finally {
    await db.end();
  }
}
seed().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
