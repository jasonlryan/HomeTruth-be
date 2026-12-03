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
const partnerName = "Alder Vale Homes (Demo)";
const programmeName = "Seasonal Home Care";
const campaignNames = {
  measured: "Autumn Home Check-in",
  small: "New Homeowner Welcome",
  empty: "Winter Maintenance Preview",
};
const legacyStaffRoles = ["analyst", "privacy_auditor"];
const reportingRoles = ["analyst", "sponsor", "programme_manager"];
const staffRoles = [...legacyStaffRoles, "sponsor", "programme_manager"];
const month = "2026-10";
const occurred = new Date(`${month}-15T12:00:00Z`);
const scopes = [
  "hometruth_processing",
  "aggregate_analytics",
  "partner_reporting",
];

async function createFixture(
  transaction,
  password,
  identityKey = programmeKey,
  prefix = "",
) {
  const options = { transaction };
  if (
    await M.PartnerProgramme.count({
      where: { programme_key: identityKey },
      ...options,
    })
  )
    throw new Error("Fixture programme already exists; refusing to overwrite");
  const create = (model, data) => model.create(data, options);
  const partner = await create(M.Partner, {
    name: partnerName,
    partner_type: "other",
    status: "active",
    reporting_mode: "aggregate_only",
  });
  const programme = await create(M.PartnerProgramme, {
    partner_id: partner.id,
    programme_key: identityKey,
    name: programmeName,
    status: "active",
  });
  const staff = {};
  for (const role of staffRoles) {
    const email = `${prefix}${role}.evidence.demo@example.invalid`;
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
      campaign_key: `${prefix}ht331-demo-${key}`,
      name: campaignNames[key],
      status: "active",
    });
    const cohort = await create(M.PartnerCohort, {
      partner_id: partner.id,
      partner_programme_id: programme.id,
      partner_campaign_id: campaign.id,
      cohort_key: `${prefix}ht331-demo-${key}`,
      name: campaignNames[key],
      status: "active",
      reporting_level: "aggregate_only",
    });
    campaigns[key] = campaign.id;
    for (let index = 0; index < population; index++) {
      const user = await create(M.User, {
        email: `${prefix}${key}.${index}.evidence.demo@example.invalid`,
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
          occurred_at: activity_date
            ? new Date(`${activity_date}T12:00:00Z`)
            : occurred,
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
    programmeKey: identityKey,
    programmeId: programme.id,
    month,
    campaigns,
    staff,
    password,
  };
}

function readManifest(file = manifestPath) {
  try {
    return JSON.parse(fs.readFileSync(file));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}
function writeManifest(manifest, file = manifestPath) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(manifest, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
async function recoverFixture(
  programme,
  password,
  transaction,
  identityKey = programmeKey,
  prefix = "",
) {
  const options = { transaction };
  assert.equal(programme.programme_key, identityKey);
  assert(
    [programmeName, "Synthetic engagement rehearsal"].includes(programme.name),
  );
  const partner = await M.Partner.findByPk(programme.partner_id, options);
  assert([partnerName, "Synthetic evidence partner"].includes(partner.name));
  assert.equal(partner.partner_type, "other");
  assert.equal(partner.reporting_mode, "aggregate_only");
  const staff = {};
  for (const role of staffRoles) {
    const email = `${prefix}${role}.evidence.demo@example.invalid`;
    let user = await M.User.findOne({ where: { email }, ...options });
    if (!user) {
      assert(
        !legacyStaffRoles.includes(role),
        "Expected existing synthetic staff account",
      );
      user = await M.User.create(
        {
          email,
          password,
          first_name: "Synthetic",
          last_name: role,
          role: "user",
          is_verified: true,
        },
        options,
      );
      await M.PartnerProgrammeAccess.create(
        {
          partner_id: partner.id,
          partner_programme_id: programme.id,
          user_id: user.id,
          access_role: role,
          status: "active",
          granted_at: occurred,
        },
        options,
      );
    }
    assert.equal(user.role, "user");
    assert(
      await M.PartnerProgrammeAccess.findOne({
        where: {
          partner_id: partner.id,
          partner_programme_id: programme.id,
          user_id: user.id,
          access_role: role,
          status: "active",
        },
        ...options,
      }),
      "Expected synthetic role assignment",
    );
    if (!(await bcrypt.compare(password, user.password)))
      await user.update({ password }, options);
    staff[role] = { id: user.id, email };
  }
  const campaigns = {};
  for (const key of ["measured", "small", "empty"]) {
    const campaign = await M.PartnerCampaign.findOne({
      where: {
        partner_programme_id: programme.id,
        campaign_key: `${prefix}ht331-demo-${key}`,
      },
      ...options,
    });
    assert(campaign, "Expected complete synthetic campaigns");
    const cohort = await M.PartnerCohort.findOne({
      where: {
        partner_id: partner.id,
        partner_programme_id: programme.id,
        partner_campaign_id: campaign.id,
        cohort_key: `${prefix}ht331-demo-${key}`,
      },
      ...options,
    });
    assert(cohort, "Expected synthetic cohort");
    for (const row of [campaign, cohort]) {
      assert([campaignNames[key], `Synthetic ${key}`].includes(row.name));
      if (row.name !== campaignNames[key])
        await row.update({ name: campaignNames[key] }, options);
    }
    campaigns[key] = campaign.id;
  }
  if (programme.name !== programmeName)
    await programme.update({ name: programmeName }, options);
  if (partner.name !== partnerName)
    await partner.update({ name: partnerName }, options);
  return {
    version: 1,
    synthetic: true,
    programmeKey: identityKey,
    programmeId: programme.id,
    month,
    campaigns,
    staff,
    password,
  };
}
async function seed({
  identityKey = programmeKey,
  prefix = "",
  file = manifestPath,
  quiet = false,
} = {}) {
  const previous = readManifest(file);
  if (previous) {
    assert.equal(previous.synthetic, true);
    assert.equal(previous.programmeKey, identityKey);
  }
  const password = previous?.password || crypto.randomBytes(24).toString("hex");
  assert(typeof password === "string" && /^[a-f0-9]{48}$/.test(password));
  // Persist credentials atomically before the DB commit; a final-write failure can be retried.
  writeManifest(
    { version: 1, synthetic: true, programmeKey: identityKey, month, password },
    file,
  );
  const fixture = await db.transaction(async (transaction) => {
    const existing = await M.PartnerProgramme.findOne({
      where: { programme_key: identityKey },
      transaction,
    });
    return existing
      ? recoverFixture(existing, password, transaction, identityKey, prefix)
      : createFixture(transaction, password, identityKey, prefix);
  });
  writeManifest(fixture, file);
  if (!quiet)
    console.log(
      "Synthetic partner fixture ready. Private credentials and IDs: .investor-demo/partner-evidence.json.",
    );
  return fixture;
}
async function validate({
  identityKey = programmeKey,
  prefix = "",
  file = manifestPath,
} = {}) {
  const fixture = readManifest(file);
  assert(
    fixture,
    "Run the synthetic partner seed to recover its private manifest",
  );
  assert.equal(fixture.synthetic, true);
  assert.equal(fixture.programmeKey, identityKey);
  assert.equal(fixture.month, month);
  assert(
    Number.isSafeInteger(fixture.programmeId),
    "Incomplete fixture manifest; rerun seed",
  );
  const programme = await M.PartnerProgramme.findByPk(fixture.programmeId);
  assert(programme, "Fixture database was reset; rerun seed");
  assert.equal(programme.programme_key, identityKey);
  const partner = await M.Partner.findByPk(programme.partner_id);
  assert.equal(partner.name, partnerName);
  assert.equal(programme.name, programmeName);
  assert.equal(partner.partner_type, "other");
  assert.equal(partner.reporting_mode, "aggregate_only");
  for (const role of staffRoles) {
    const staff = fixture.staff[role];
    if (!staff && !legacyStaffRoles.includes(role)) continue;
    assert(staff, "Missing required legacy staff identity; rerun seed");
    assert.equal(staff.email, `${prefix}${role}.evidence.demo@example.invalid`);
    const user = await M.User.findByPk(staff.id);
    assert.equal(user.email, staff.email);
    assert(
      await bcrypt.compare(fixture.password, user.password),
      "Fixture credentials need seed recovery",
    );
    assert(
      await M.PartnerProgrammeAccess.findOne({
        where: {
          partner_id: partner.id,
          partner_programme_id: programme.id,
          user_id: user.id,
          access_role: role,
          status: "active",
        },
      }),
      "Expected active synthetic assignment",
    );
  }
  return fixture;
}
async function verify() {
  const fixture = await validate();
  assert(
    staffRoles.every((role) => fixture.staff[role]),
    "Rerun seed to add all governed partner roles",
  );
  const programme = await M.PartnerProgramme.findByPk(fixture.programmeId);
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
    for (const role of reportingRoles) {
      const roleReport = await Evidence.report(
        fixture.staff[role].id,
        programme.id,
        { month },
      );
      assert.deepEqual(roleReport.partitions, report.partitions);
      const pack = await Evidence.report(
        fixture.staff[role].id,
        programme.id,
        { month },
        true,
      );
      assert.deepEqual(pack.partitions, report.partitions);
      await Evidence.definitions(fixture.staff[role].id, programme.id);
    }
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
      "Verified default-off gate, scoped real-MySQL aggregates, 10 eligible / 5 engaging = 50%, both protected cells, empty/small partitions, sponsor/programme-manager/analyst exports, definitions-only auditor and fresh export.",
    );
  } finally {
    process.env.PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS = "";
  }
}

async function cleanupFixture(fixture) {
  await db.transaction(async (transaction) => {
    const options = { transaction };
    const programme = await M.PartnerProgramme.findByPk(
      fixture.programmeId,
      options,
    );
    assert(programme.programme_key.startsWith(`${programmeKey}-probe-`));
    const cohorts = await M.PartnerCohort.findAll({
      where: { partner_programme_id: programme.id },
      ...options,
    });
    const members = await M.CohortMember.findAll({
      where: { partner_cohort_id: cohorts.map((c) => c.id) },
      ...options,
    });
    const assignments = await M.PartnerProgrammeAccess.findAll({
      where: { partner_programme_id: programme.id },
      ...options,
    });
    const users = [
      ...members.map((m) => m.user_id),
      ...assignments.map((access) => access.user_id),
    ];
    await M.PartnerAccessAuditEvent.destroy({
      where: { partner_programme_id: programme.id },
      ...options,
    });
    await M.PilotEvent.destroy({
      where: { partner_programme_id: programme.id },
      ...options,
    });
    await M.ConsentRecord.destroy({
      where: { partner_id: programme.partner_id },
      ...options,
    });
    await M.CohortMember.destroy({
      where: { id: members.map((m) => m.id) },
      ...options,
    });
    await M.PartnerProgrammeAccess.destroy({
      where: { partner_programme_id: programme.id },
      ...options,
    });
    await M.PartnerCohort.destroy({
      where: { partner_programme_id: programme.id },
      ...options,
    });
    await M.PartnerCampaign.destroy({
      where: { partner_programme_id: programme.id },
      ...options,
    });
    await programme.destroy(options);
    await M.Partner.destroy({
      where: { id: programme.partner_id },
      ...options,
    });
    await M.User.destroy({ where: { id: users }, ...options });
  });
}
async function probe() {
  const originalManifestHash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(manifestPath))
    .digest("hex");
  const suffix = crypto.randomBytes(6).toString("hex");
  const fixture = await db.transaction((transaction) =>
    createFixture(
      transaction,
      crypto.randomBytes(24).toString("hex"),
      `${programmeKey}-probe-${suffix}`,
      `${suffix}.`,
    ),
  );
  try {
    const programme = await M.PartnerProgramme.findByPk(fixture.programmeId);
    process.env.PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS = String(programme.id);
    const report = await Evidence.report(
      fixture.staff.analyst.id,
      programme.id,
      { month },
    );
    const measured = report.partitions.find(
      (p) => p.campaign.id === fixture.campaigns.measured,
    );
    assert.equal(measured.eligibleParticipants, 10);
    assert.equal(
      measured.metrics.find((m) => m.key === "taskEngagement").count,
      5,
    );
    assert.equal(
      measured.metrics.find((m) => m.key === "taskEngagement").rate,
      50,
    );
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

    const expectExcluded = async () => {
      const result = await Evidence.report(
        fixture.staff.analyst.id,
        programme.id,
        { month },
      );
      const partition = result.partitions.find(
        (p) => p.campaign.id === fixture.campaigns.measured,
      );
      assert.equal(partition.state, "suppressed");
      assert.equal(partition.eligibleParticipants, null);
      assert.deepEqual(partition.metrics, []);
    };
    // AC1: absence of a required consent and non-current membership each exclude a person.
    const savedConsent = consent.get({ plain: true });
    await consent.destroy();
    try {
      await expectExcluded();
    } finally {
      await M.ConsentRecord.create(savedConsent);
    }
    const member = await M.CohortMember.findByPk(original.cohort_member_id);
    const initialStatus = member.membership_status;
    for (const membership_status of ["withdrawn", "removed"]) {
      await member.update({ membership_status });
      try {
        await expectExcluded();
      } finally {
        await member.update({ membership_status: initialStatus });
      }
    }
    const duplicateMember = await M.CohortMember.create({
      partner_cohort_id: member.partner_cohort_id,
      user_id: member.user_id,
      membership_status: "active",
      joined_at: member.joined_at,
    });
    try {
      await expectExcluded();
    } finally {
      await duplicateMember.destroy();
    }
    assert.deepEqual(
      (await Evidence.report(fixture.staff.analyst.id, programme.id, { month }))
        .partitions,
      report.partitions,
    );
    // AC3: a previously successful export must be denied after the assignment is revoked.
    const exported = await Evidence.report(
      fixture.staff.analyst.id,
      programme.id,
      { month },
      true,
    );
    assert.deepEqual(exported.partitions, report.partitions);
    const assignment = await M.PartnerProgrammeAccess.findOne({
      where: {
        partner_programme_id: programme.id,
        user_id: fixture.staff.analyst.id,
      },
    });
    await assignment.update({ status: "revoked", revoked_at: new Date() });
    await assert.rejects(
      Evidence.report(fixture.staff.analyst.id, programme.id, { month }, true),
      (error) => error.statusCode === 403,
    );
    console.log(
      "Disposable MySQL probe passed: distinct task events remain 5/10=50%; missing/withdrawn consent, withdrawn/removed membership and duplicate enrolment cannot inflate reports; export rechecked after revocation; persistent fixture untouched.",
    );
  } finally {
    process.env.PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS = "";
    await cleanupFixture(fixture);
    assert(
      crypto
        .createHash("sha256")
        .update(fs.readFileSync(manifestPath))
        .digest("hex") === originalManifestHash,
      "Disposable probe must preserve persistent manifest",
    );
  }
}
async function recoveryTest() {
  const suffix = crypto.randomBytes(6).toString("hex");
  const settings = {
    identityKey: `${programmeKey}-probe-${suffix}`,
    prefix: `${suffix}.`,
    file: path.join(directory, `partner-recovery-${suffix}.json`),
    quiet: true,
  };
  const persistent = await validate();
  const originalManifest = fs.readFileSync(manifestPath, "utf8");
  const blocked = require("node:child_process").spawnSync(
    process.execPath,
    [__filename, "seed"],
    { encoding: "utf8" },
  );
  assert.equal(
    blocked.status,
    1,
    "Concurrent seed must fail while writer lock is held",
  );
  assert(
    blocked.stderr.includes("EEXIST"),
    "Writer lock must guard first manifest write",
  );
  let fixture;
  try {
    fixture = await seed(settings);
    const originalId = fixture.programmeId;
    const originalPassword = fixture.password;
    const originalCampaigns = { ...fixture.campaigns };
    const populationIdentity = async () => {
      const cohorts = await M.PartnerCohort.findAll({
        where: { partner_programme_id: fixture.programmeId },
        attributes: ["id"],
        raw: true,
      });
      const members = await M.CohortMember.findAll({
        where: { partner_cohort_id: cohorts.map((c) => c.id) },
        attributes: ["id", "user_id"],
        order: [["id", "ASC"]],
        raw: true,
      });
      const events = await M.PilotEvent.findAll({
        where: { partner_programme_id: fixture.programmeId },
        attributes: ["id", "cohort_member_id", "event_name"],
        order: [["id", "ASC"]],
        raw: true,
      });
      return JSON.stringify([members, events]);
    };
    const originalPopulation = await populationIdentity();
    const legacyIds = Object.fromEntries(
      legacyStaffRoles.map((role) => [role, fixture.staff[role].id]),
    );
    const legacyManifest = {
      ...fixture,
      staff: Object.fromEntries(
        legacyStaffRoles.map((role) => [role, fixture.staff[role]]),
      ),
    };
    writeManifest(legacyManifest, settings.file);
    const legacyText = fs.readFileSync(settings.file, "utf8");
    await validate(settings);
    assert(
      fs.readFileSync(settings.file, "utf8") === legacyText,
      "Legacy validation must stay read-only",
    );
    await db.transaction(async (transaction) => {
      const options = { transaction };
      for (const role of staffRoles.filter(
        (role) => !legacyStaffRoles.includes(role),
      )) {
        const userId = fixture.staff[role].id;
        await M.PartnerProgrammeAccess.destroy({
          where: { partner_programme_id: fixture.programmeId, user_id: userId },
          ...options,
        });
        await M.User.destroy({ where: { id: userId }, ...options });
      }
      const programme = await M.PartnerProgramme.findByPk(
        fixture.programmeId,
        options,
      );
      await programme.update(
        { name: "Synthetic engagement rehearsal" },
        options,
      );
      await M.Partner.update(
        { name: "Synthetic evidence partner" },
        { where: { id: programme.partner_id }, ...options },
      );
      for (const key of Object.keys(fixture.campaigns)) {
        await M.PartnerCampaign.update(
          { name: `Synthetic ${key}` },
          { where: { id: fixture.campaigns[key] }, ...options },
        );
        await M.PartnerCohort.update(
          { name: `Synthetic ${key}` },
          {
            where: { partner_campaign_id: fixture.campaigns[key] },
            ...options,
          },
        );
      }
    });
    fixture = await seed(settings);
    assert.equal(fixture.programmeId, originalId);
    assert.deepEqual(fixture.campaigns, originalCampaigns);
    assert(
      (await populationIdentity()) === originalPopulation,
      "Role/name upgrade must preserve member and activity identities",
    );
    for (const role of legacyStaffRoles)
      assert.equal(fixture.staff[role].id, legacyIds[role]);
    assert(
      staffRoles.every((role) => fixture.staff[role]),
      "Recovery must add new governed roles",
    );
    await validate(settings);
    assert.equal((await seed(settings)).programmeId, originalId);
    assert(
      (await validate(settings)).password === originalPassword,
      "Repeated seed must preserve credentials",
    );
    // Interrupted pending/final manifest writes and a missing final manifest recover by key.
    writeManifest(
      {
        version: 1,
        synthetic: true,
        programmeKey: settings.identityKey,
        month,
        password: originalPassword,
      },
      settings.file,
    );
    assert.equal((await seed(settings)).programmeId, originalId);
    fs.writeFileSync(settings.file, "{partial", { mode: 0o600 });
    fixture = await seed(settings);
    assert.equal(fixture.programmeId, originalId);
    await validate(settings);
    fs.unlinkSync(settings.file);
    fixture = await seed(settings);
    assert.equal(fixture.programmeId, originalId);
    await validate(settings);
    // A stale ID pointing at another programme must not change that programme.
    writeManifest(
      { ...fixture, programmeId: persistent.programmeId },
      settings.file,
    );
    fixture = await seed(settings);
    assert.equal(fixture.programmeId, originalId);
    // Simulate a clean reset only for this disposable namespace; no whole-DB reset.
    await cleanupFixture(fixture);
    fixture = await seed(settings);
    assert.notEqual(fixture.programmeId, originalId);
    await validate(settings);
    // Startup validation must leave both credentials and fixture data unchanged.
    const fingerprint = async () => {
      const programme = await M.PartnerProgramme.findByPk(fixture.programmeId);
      const cohorts = await M.PartnerCohort.findAll({
        where: { partner_programme_id: programme.id },
        raw: true,
        order: [["id", "ASC"]],
      });
      const rows = await Promise.all([
        M.PilotEvent.findAll({
          where: { partner_programme_id: programme.id },
          raw: true,
          order: [["id", "ASC"]],
        }),
        M.ConsentRecord.findAll({
          where: { partner_id: programme.partner_id },
          raw: true,
          order: [["id", "ASC"]],
        }),
        M.CohortMember.findAll({
          where: { partner_cohort_id: cohorts.map((c) => c.id) },
          raw: true,
          order: [["id", "ASC"]],
        }),
        M.PartnerAccessAuditEvent.findAll({
          where: { partner_programme_id: programme.id },
          raw: true,
          order: [["id", "ASC"]],
        }),
        M.User.findAll({
          where: { id: Object.values(fixture.staff).map((u) => u.id) },
          attributes: ["id", "password", "updatedAt"],
          raw: true,
          order: [["id", "ASC"]],
        }),
      ]);
      return crypto
        .createHash("sha256")
        .update(JSON.stringify(rows))
        .digest("hex");
    };
    const before = await fingerprint();
    const manifestBefore = fs.readFileSync(settings.file, "utf8");
    await validate(settings);
    await validate(settings);
    assert(
      (await fingerprint()) === before,
      "Read-only validation must preserve database rows",
    );
    assert(
      fs.readFileSync(settings.file, "utf8") === manifestBefore,
      "Read-only validation must preserve manifest",
    );
    assert(
      fs.readFileSync(manifestPath, "utf8") === originalManifest,
      "Recovery probes must preserve persistent manifest",
    );
    await validate();
    console.log(
      "Recovery tests passed: legacy names/manifest/roles, stable identities, repeated seed, pending/partial/missing manifest, stale foreign ID, namespace-only clean reset, read-only validation; persistent fixture untouched.",
    );
  } finally {
    const existing = await M.PartnerProgramme.findOne({
      where: { programme_key: settings.identityKey },
    });
    if (existing) await cleanupFixture({ programmeId: existing.id });
    if (fs.existsSync(settings.file)) fs.unlinkSync(settings.file);
  }
}
const command = process.argv[2];
const commands = {
  seed,
  verify,
  probe,
  "recovery-test": recoveryTest,
  validate: async () => {
    await validate();
    console.log(
      "Read-only synthetic fixture identity, credentials and role assignments validated.",
    );
  },
};
async function main() {
  assert(
    commands[command],
    "Usage: node scripts/investor-demo/partner-evidence.js seed|validate|verify|probe|recovery-test",
  );
  // Serialize writers without changing the persistent fixture during startup validation.
  const lock = path.join(directory, "partner-evidence.lock");
  let locked = false;
  try {
    if (["seed", "probe", "recovery-test"].includes(command)) {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      locked = true;
    }
    await commands[command]();
  } finally {
    if (locked) fs.unlinkSync(lock);
  }
}
main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => db.close());
