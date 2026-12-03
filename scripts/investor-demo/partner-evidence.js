"use strict";

// Opt-in synthetic data only. Guard the destination before importing app models.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const assert = require("node:assert/strict");
const directory = path.resolve(__dirname, "../../.investor-demo");
const env = require("dotenv").parse(
  fs.readFileSync(path.join(directory, "local.env")),
);
if (
  env.DB_NAME !== "hometruth_investor_demo" ||
  env.DB_HOST !== "127.0.0.1" ||
  env.DB_PORT !== "3360" ||
  env.DB_USER !== "investor_demo" ||
  !env.DB_PASSWORD
)
  throw new Error("Expected the isolated local investor demo database");
// Never inherit real integration credentials or a partner approval allowlist.
for (const key of Object.keys(process.env))
  if (key !== "PATH" && key !== "HOME") delete process.env[key];
Object.assign(
  process.env,
  Object.fromEntries(
    ["DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"].map((key) => [
      key,
      env[key],
    ]),
  ),
  {
    AUTO_SYNC_DB: "false",
    APP_ENV: "test",
    NODE_ENV: "test",
    PORT: "8360",
    JWT_SECRET: "synthetic-fixture-only",
    SERPAPI_KEY: "demo-disabled",
    SENDGRID_API_KEY: "SG.demo-disabled",
    OPENAI_API_KEY: "demo-disabled",
    FRONTEND_URL: "http://localhost:3014",
    APP_NAME: "HomeTruth",
    SERVER_BASE_URL: "http://127.0.0.1:8360",
    AGENCY_REF: "demo",
    CLIENT_ID: "demo",
    CLIENT_SECRET: "demo",
  },
);
process.env.PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS = "";
const db = require("../../config/database");
const M = require("../../models");
const Evidence = require("../../services/partnerEvidenceService");
const manifestPath = path.join(directory, "partner-evidence.json");
const programmeKey = "ht331-synthetic-evidence-v1";
const month = "2026-10";
const occurred = new Date(`${month}-15T12:00:00Z`);
const scopes = [
  "hometruth_processing",
  "aggregate_analytics",
  "partner_reporting",
];

async function seed() {
  if (fs.existsSync(manifestPath))
    throw new Error(
      "Fixture already exists; use verify. Reset the isolated database to rebuild.",
    );
  const password = crypto.randomBytes(24).toString("hex");
  // User.beforeSave hashes plaintext; pre-hashing here would prevent login.
  const manifest = await db.transaction(async (transaction) => {
    const options = { transaction };
    if (
      await M.PartnerProgramme.count({
        where: { programme_key: programmeKey },
        ...options,
      })
    )
      throw new Error(
        "Fixture programme already exists; refusing to overwrite",
      );
    const create = (model, data) => model.create(data, options);
    const partner = await create(M.Partner, {
      name: "Synthetic evidence partner",
      partner_type: "other",
      status: "active",
      reporting_mode: "aggregate_only",
    });
    const programme = await create(M.PartnerProgramme, {
      partner_id: partner.id,
      programme_key: programmeKey,
      name: "Synthetic engagement rehearsal",
      status: "active",
    });
    const staff = {};
    for (const role of ["analyst", "privacy_auditor"]) {
      const email = `${role}.evidence.demo@example.invalid`;
      const user = await create(M.User, {
        email,
        password,
        first_name: "Synthetic",
        last_name: role,
        role: "user",
        is_verified: true,
      });
      await create(M.PartnerProgrammeAccess, {
        partner_id: partner.id,
        partner_programme_id: programme.id,
        user_id: user.id,
        access_role: role,
        status: "active",
        granted_at: occurred,
      });
      staff[role] = { id: user.id, email };
    }
    const campaigns = {};
    for (const [key, population] of [
      ["measured", 10],
      ["small", 4],
      ["empty", 0],
    ]) {
      const campaign = await create(M.PartnerCampaign, {
        partner_programme_id: programme.id,
        campaign_key: `ht331-demo-${key}`,
        name: `Synthetic ${key}`,
        status: "active",
      });
      const cohort = await create(M.PartnerCohort, {
        partner_id: partner.id,
        partner_programme_id: programme.id,
        partner_campaign_id: campaign.id,
        cohort_key: `ht331-demo-${key}`,
        name: `Synthetic ${key}`,
        status: "active",
        reporting_level: "aggregate_only",
      });
      campaigns[key] = campaign.id;
      for (let index = 0; index < population; index++) {
        const user = await create(M.User, {
          email: `${key}.${index}.evidence.demo@example.invalid`,
          password: crypto.randomBytes(24).toString("hex"),
          role: "user",
          is_verified: true,
        });
        const member = await create(M.CohortMember, {
          partner_cohort_id: cohort.id,
          user_id: user.id,
          membership_status: "active",
          joined_at: new Date(`${month}-01T00:00:00Z`),
        });
        for (const scope of scopes)
          await create(M.ConsentRecord, {
            partner_id: partner.id,
            partner_cohort_id: cohort.id,
            cohort_member_id: member.id,
            user_id: user.id,
            consent_scope: scope,
            consent_type:
              scope === "hometruth_processing"
                ? "processing"
                : scope === "partner_reporting"
                  ? "reporting"
                  : "analytics",
            consent_version: "synthetic-v1",
            status: "granted",
            granted_at: occurred,
            recorded_at: occurred,
          });
        const event = async (event_name, activity_date = null) =>
          create(M.PilotEvent, {
            partner_id: partner.id,
            partner_programme_id: programme.id,
            partner_campaign_id: campaign.id,
            partner_cohort_id: cohort.id,
            cohort_member_id: member.id,
            user_id: user.id,
            event_name,
            consent_scope: "aggregate_analytics",
            partner_context_allowed: true,
            occurred_at: occurred,
            activity_date,
          });
        await event("signup_completed"); // 10/10, no small complement.
        if (index < 5) {
          await event("property_setup_completed");
          await event("tasks_generated");
          await event("task_completed");
          await event("pilot_daily_activity", `${month}-14`);
          await event("pilot_daily_activity", `${month}-15`);
        }
        if (index < 2) await event("document_linked"); // Protected numerator.
        if (index < 8) await event("property_chat_question"); // Protected complement.
        // Feedback deliberately remains measured zero.
      }
    }
    return {
      version: 1,
      synthetic: true,
      programmeKey,
      programmeId: programme.id,
      month,
      campaigns,
      staff,
      password,
    };
  });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  console.log(
    "Seeded synthetic partner fixture. Credentials and IDs: .investor-demo/partner-evidence.json (private).",
  );
}
async function verify() {
  const fixture = JSON.parse(fs.readFileSync(manifestPath));
  assert.equal(fixture.synthetic, true);
  assert.equal(fixture.programmeKey, programmeKey);
  const programme = await M.PartnerProgramme.findByPk(fixture.programmeId);
  assert.equal(programme.programme_key, programmeKey);
  for (const staff of Object.values(fixture.staff)) {
    const user = await M.User.findByPk(staff.id);
    assert.equal(user.email, staff.email);
    assert(
      await bcrypt.compare(fixture.password, user.password),
      "Fixture login must work through User password hook",
    );
  }
  assert.equal(
    (await Evidence.report(fixture.staff.analyst.id, programme.id, { month }))
      .state,
    "approval_required",
  );
  // Test-process gate only; does not change any API environment or approve real reporting.
  process.env.PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS = String(programme.id);
  try {
    const report = await Evidence.report(
      fixture.staff.analyst.id,
      programme.id,
      { month },
    );
    const byId = new Map(
      report.partitions.map((partition) => [partition.campaign.id, partition]),
    );
    const measured = byId.get(fixture.campaigns.measured);
    assert.equal(measured.eligibleParticipants, 10);
    const metrics = Object.fromEntries(
      measured.metrics.map((metric) => [metric.key, metric]),
    );
    for (const key of [
      "propertySetup",
      "taskGeneration",
      "taskEngagement",
      "repeatUse",
    ]) {
      assert.equal(metrics[key].count, 5);
      assert.equal(metrics[key].rate, 50);
    }
    assert.equal(metrics.activation.count, 10);
    assert.equal(metrics.feedback.count, 0);
    for (const key of ["documents", "propertyQuestions"]) {
      assert.equal(metrics[key].state, "suppressed");
      assert.equal(metrics[key].count, null);
      assert.equal(metrics[key].rate, null);
    }
    for (const [key, state] of [
      ["small", "suppressed"],
      ["empty", "no_data"],
    ]) {
      const p = byId.get(fixture.campaigns[key]);
      assert.equal(p.state, state);
      assert.equal(p.eligibleParticipants, null);
      assert.deepEqual(p.metrics, []);
    }
    // Duplicate events must never inflate distinct-person engagement.
    const original = await M.PilotEvent.findOne({
      where: {
        partner_programme_id: programme.id,
        partner_campaign_id: fixture.campaigns.measured,
        event_name: "task_completed",
      },
    });
    const values = { ...original.get({ plain: true }) };
    delete values.id;
    delete values.createdAt;
    delete values.updatedAt;
    const duplicate = await M.PilotEvent.create(values);
    try {
      assert.deepEqual(
        (
          await Evidence.report(fixture.staff.analyst.id, programme.id, {
            month,
          })
        ).partitions,
        report.partitions,
      );
    } finally {
      await duplicate.destroy();
    }
    // Withdrawal removes historical activity. Restore only our inserted consent evidence.
    const consent = await M.ConsentRecord.findOne({
      where: {
        partner_id: programme.partner_id,
        cohort_member_id: original.cohort_member_id,
        consent_scope: "partner_reporting",
      },
    });
    const withdrawalValues = {
      ...consent.get({ plain: true }),
      status: "withdrawn",
      recorded_at: new Date(),
    };
    delete withdrawalValues.id;
    delete withdrawalValues.createdAt;
    delete withdrawalValues.updatedAt;
    const withdrawal = await M.ConsentRecord.create(withdrawalValues);
    try {
      const changed = await Evidence.report(
        fixture.staff.analyst.id,
        programme.id,
        { month },
      );
      const protectedPartition = changed.partitions.find(
        (p) => p.campaign.id === fixture.campaigns.measured,
      );
      assert.equal(protectedPartition.state, "suppressed");
      assert.equal(protectedPartition.eligibleParticipants, null);
      assert.deepEqual(protectedPartition.metrics, []);
    } finally {
      await withdrawal.destroy();
    }
    assert.deepEqual(
      (await Evidence.report(fixture.staff.analyst.id, programme.id, { month }))
        .partitions,
      report.partitions,
    );
    const filtered = await Evidence.report(
      fixture.staff.analyst.id,
      programme.id,
      { month, campaignId: String(fixture.campaigns.measured) },
    );
    assert.deepEqual(filtered.partitions, [measured]);
    await Evidence.definitions(fixture.staff.privacy_auditor.id, programme.id);
    await assert.rejects(
      Evidence.report(fixture.staff.privacy_auditor.id, programme.id, {
        month,
      }),
      (error) => error.statusCode === 403,
    );
    const exported = await Evidence.report(
      fixture.staff.analyst.id,
      programme.id,
      { month },
      true,
    );
    assert.deepEqual(exported.partitions, report.partitions);
    console.log(
      "Verified default-off gate, scoped real-MySQL aggregates, 10 eligible / 5 engaging = 50%, duplicate-event deduplication, restored withdrawal, both protected cells, empty/small partitions, definitions-only auditor and fresh export.",
    );
  } finally {
    process.env.PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS = "";
  }
}
const command = process.argv[2];
if (!["seed", "verify"].includes(command)) {
  console.error(
    "Usage: node scripts/investor-demo/partner-evidence.js seed|verify",
  );
  db.close();
  process.exitCode = 1;
} else
  (command === "seed" ? seed() : verify())
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(() => db.close());
