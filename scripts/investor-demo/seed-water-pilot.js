"use strict";
// Synthetic scenario only: reproducible source records, not observed customer data.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const mysql = require("mysql2/promise"),
  bcrypt = require("bcryptjs");
const W = require("../../services/waterPilotContract");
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
const date = "2026-10-01 12:00:00",
  assessment = "2026-10-20T12:00:00.000Z";
async function seed() {
  const db = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
  });
  let added = 0;
  const identities = [];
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
    assert.equal(partner.partner_type, "insurer");
    assert.equal(partner.reporting_mode, "aggregate_only");
    async function ensure(table, where, values) {
      const fields = Object.keys(where),
        clause = fields.map((k) => "`" + k + "`=?").join(" AND ");
      const [existing] = await db.execute(
        "SELECT * FROM `" + table + "` WHERE " + clause + " FOR UPDATE",
        Object.values(where),
      );
      assert(existing.length <= 1, "Duplicate fixture record " + table);
      if (existing.length) return existing[0];
      const data = { ...where, ...values };
      const keys = Object.keys(data);
      const [result] = await db.execute(
        "INSERT INTO `" +
          table +
          "` (" +
          keys.map((k) => "`" + k + "`").join(",") +
          ") VALUES (" +
          keys.map(() => "?").join(",") +
          ")",
        Object.values(data).map((v) =>
          v && typeof v === "object" ? JSON.stringify(v) : v,
        ),
      );
      added++;
      return { ...data, id: result.insertId };
    }
    const campaign = await ensure(
      "partner_campaigns",
      { partner_programme_id: programme.id, campaign_key: W.CAMPAIGN_KEY },
      {
        name: "Escape-of-water readiness (Synthetic Pilot)",
        status: "active",
        start_date: "2026-10-01",
        end_date: "2026-10-31",
        acquisition_config: { synthetic: true, version: W.VERSION },
        created_at: date,
        updated_at: date,
      },
    );
    const cohort = await ensure(
      "partner_cohorts",
      {
        partner_id: partner.id,
        partner_programme_id: programme.id,
        partner_campaign_id: campaign.id,
        cohort_key: W.CAMPAIGN_KEY,
      },
      {
        name: "Forty synthetic water-readiness households",
        status: "active",
        reporting_level: "aggregate_only",
        target_size: 40,
        start_date: "2026-10-01",
        end_date: "2026-10-31",
        created_at: date,
        updated_at: date,
      },
    );
    const lockedPassword = await bcrypt.hash(
      crypto.randomBytes(48).toString("hex"),
      10,
    );
    for (let i = 0; i < 40; i++) {
      const arm = i < 20 ? "guided" : "usual",
        j = i % 20,
        source = W.CAMPAIGN_KEY + ":" + i;
      const user = await ensure(
        "users",
        { email: `household.${i}.water.insurer.demo@example.invalid` },
        {
          first_name: "Synthetic",
          last_name: `Water household ${i + 1}`,
          password: lockedPassword,
          role: "user",
          is_verified: 1,
          createdAt: date,
          updatedAt: date,
        },
      );
      assert.equal(user.role, "user");
      const home = await ensure(
        "properties",
        { source_ref: source },
        {
          property_type: i % 2 ? "flat" : "house",
          tenure: i % 2 ? "leasehold" : "freehold",
          lifecycle_status: "active",
          source_type: "system",
          created_by_user_id: user.id,
          created_at: date,
          updated_at: date,
        },
      );
      assert.equal(home.created_by_user_id, user.id);
      await ensure(
        "property_addresses",
        { property_id: home.id, is_current: 1 },
        {
          address_line_1: `${i + 1} Synthetic Water Pilot Walk`,
          town_city: "Brighton",
          country: "GB",
          source_type: "system",
          valid_from: "2026-10-01",
          created_at: date,
          updated_at: date,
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
          source_ref: source,
          start_date: "2026-10-01",
          verification_status: "unverified",
          created_at: date,
          updated_at: date,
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
          joined_at: date,
          created_at: date,
          updated_at: date,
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
            consent_version: "kan59-synthetic-v1",
          },
          {
            consent_type: type,
            status: "granted",
            granted_at: date,
            recorded_at: date,
            source_type: "system",
            source_ref: source,
            created_at: date,
            updated_at: date,
          },
        );
        assert.equal(
          consent.status,
          "granted",
          "Do not restore a withdrawn fixture consent",
        );
      }
      const ready = j < (arm === "guided" ? 15 : 10);
      const evidence = !ready
        ? "needs_help"
        : j < 5
          ? "homeowner_reported"
          : "evidenced";
      const helpReason = ready
        ? "none"
        : arm === "guided"
          ? "cannot_locate"
          : j < 15
            ? "cannot_operate"
            : "needs_professional";
      const observation = {
        version: W.VERSION,
        synthetic: true,
        arm,
        evidence,
        helpReason,
        locatedStopTap: ready || helpReason !== "cannot_locate",
        safeNextStep: ready,
        unresolvedIssue: !ready,
        assessedAt: assessment,
        deliveryCostPence: arm === "guided" ? 4500 : 2000,
        provenance:
          "Reconstructed synthetic scenario. Evidenced means a persisted simulated checklist source, not independently verified real-world action. No tap operation, prevented leak or claim outcome is asserted.",
      };
      const task = await ensure(
        "property_tasks",
        { generation_key: source },
        {
          property_id: home.id,
          assigned_user_id: user.id,
          task_type: "seasonal_check",
          title: "Synthetic stop-tap readiness assessment",
          description:
            arm === "guided"
              ? "Synthetic guided locate-and-safe-next-step checklist"
              : "Synthetic usual-journey locate-and-safe-next-step checklist",
          recommended_action:
            "Locate the stop tap safely and decide whether professional help is needed. Never force a stiff tap.",
          priority: "medium",
          status: ready ? "completed" : "open",
          source_type: "system",
          source_model: "Property",
          source_id: home.id,
          due_date: "2026-10-20",
          generated_at: "2026-10-15 12:00:00",
          completed_at: ready ? "2026-10-20 12:00:00" : null,
          metadata: { waterPilotObservation: observation },
          created_at: date,
          updated_at: "2026-10-20 12:00:00",
        },
      );
      assert.equal(task.property_id, home.id);
      assert.equal(task.assigned_user_id, user.id);
      const stored =
        typeof task.metadata === "string"
          ? JSON.parse(task.metadata)
          : task.metadata;
      assert.deepEqual(
        stored.waterPilotObservation,
        observation,
        "Refuse drift in source assessment",
      );
      for (const eventName of [
        "signup_completed",
        "property_setup_completed",
        "tasks_generated",
        ...(ready ? ["task_completed"] : []),
        W.EVENT,
      ]) {
        const event = await ensure(
          "pilot_events",
          {
            partner_programme_id: programme.id,
            cohort_member_id: member.id,
            event_name: eventName,
          },
          {
            partner_id: partner.id,
            partner_campaign_id: campaign.id,
            partner_cohort_id: cohort.id,
            user_id: user.id,
            property_id: home.id,
            event_category:
              eventName === W.EVENT
                ? "system"
                : eventName.includes("task")
                  ? "task"
                  : "onboarding",
            source_type: eventName.includes("task")
              ? "property_task"
              : "system",
            source_model: "PropertyTask",
            source_id: task.id,
            consent_scope: "aggregate_analytics",
            partner_context_allowed: 1,
            metadata:
              eventName === W.EVENT
                ? observation
                : { synthetic: true, fixture: W.CAMPAIGN_KEY },
            occurred_at:
              eventName === "signup_completed" ||
              eventName === "property_setup_completed"
                ? date
                : "2026-10-20 12:00:00",
            created_at: date,
            updated_at: date,
          },
        );
        assert.equal(event.user_id, user.id);
        assert.equal(event.property_id, home.id);
        assert.equal(event.partner_campaign_id, campaign.id);
        assert.equal(event.source_id, task.id);
        assert.equal(event.partner_cohort_id, cohort.id);
        assert.equal(Number(event.partner_context_allowed), 1);
        assert.equal(event.consent_scope, "aggregate_analytics");
        if (eventName === W.EVENT) {
          const recorded =
            typeof event.metadata === "string"
              ? JSON.parse(event.metadata)
              : event.metadata;
          assert.deepEqual(
            recorded,
            observation,
            "Refuse drift in observation evidence",
          );
        }
      }
      identities.push({
        memberId: member.id,
        userId: user.id,
        propertyId: home.id,
        taskId: task.id,
      });
    }
    assert.equal(new Set(identities.map((i) => i.propertyId)).size, 40);
    await db.commit();
    console.log(
      JSON.stringify({
        synthetic: true,
        programmeId: programme.id,
        campaignId: campaign.id,
        campaignKey: W.CAMPAIGN_KEY,
        households: 40,
        added,
      }),
    );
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
