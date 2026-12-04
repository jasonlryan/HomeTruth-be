"use strict";
// This opt-in fixture adds only its own namespace to the isolated demo database.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const directory = path.resolve(__dirname, "../../.investor-demo");
const env = require("dotenv").parse(
  fs.readFileSync(path.join(directory, "local.env")),
);
assert(
  env.DB_HOST === "127.0.0.1" &&
    env.DB_PORT === "3360" &&
    env.DB_NAME === "hometruth_investor_demo" &&
    env.DB_USER === "investor_demo" &&
    env.DB_PASSWORD,
  "Expected isolated investor demo database",
);
for (const key of Object.keys(process.env))
  if (!["PATH", "HOME"].includes(key)) delete process.env[key];
Object.assign(
  process.env,
  Object.fromEntries(
    ["DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD"].map((k) => [
      k,
      env[k],
    ]),
  ),
  {
    AUTO_SYNC_DB: "false",
    NODE_ENV: "test",
    APP_ENV: "test",
    PORT: "8364",
    JWT_SECRET: "synthetic-only",
    SERPAPI_KEY: "demo-disabled",
    SENDGRID_API_KEY: "SG.demo-disabled",
    OPENAI_API_KEY: "demo-disabled",
    FRONTEND_URL: "http://localhost:3024",
    APP_NAME: "HomeTruth",
    SERVER_BASE_URL: "http://127.0.0.1:8364",
    AGENCY_REF: "demo",
    CLIENT_ID: "demo",
    CLIENT_SECRET: "demo",
    PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS: "",
  },
);
if (process.argv[2] === "validate")
  console.log = (...args) => console.error(...args);
const db = require("../../config/database");
const M = require("../../models");
const Tasks = require("../../services/propertyTaskService");
const key = "kan25-insurer-preview-v1";
const manifestPath = path.join(directory, "insurer-pack.json");
const when = new Date("2026-10-15T12:00:00Z");
async function validateIdentity(manifest, programme) {
  assert(
    manifest.synthetic === true &&
      manifest.programmeKey === key &&
      typeof manifest.password === "string" &&
      manifest.password.length >= 32,
    "Unexpected fixture manifest",
  );
  assert(
    programme &&
      programme.programme_key === key &&
      programme.name === "Home Care Preview",
    "Unexpected fixture programme",
  );
  assert.deepEqual(programme.entitlement.contentPack, {
    key: "insurer-home-care",
    version: 1,
  });
  const partner = await M.Partner.findByPk(programme.partner_id);
  assert(
    partner &&
      partner.name === "Harbour Mutual (Synthetic Demo)" &&
      partner.partner_type === "insurer" &&
      partner.reporting_mode === "aggregate_only",
  );
  for (const role of ["homeowner", "analyst", "privacy_auditor"]) {
    const user = await M.User.findOne({
      where: { email: `${role}.insurer.demo@example.invalid` },
    });
    assert(
      user &&
        user.role === "user" &&
        (await bcrypt.compare(manifest.password, user.password)),
      "Synthetic credential identity mismatch; restore private manifest",
    );
    if (role === "homeowner") {
      const property = await M.Property.findOne({ where: { source_ref: key } });
      assert(
        property &&
          (await M.PropertyPerson.findOne({
            where: {
              property_id: property.id,
              user_id: user.id,
              relationship_type: "owner",
              relationship_status: "active",
              permission_level: "admin",
            },
          })),
        "Synthetic home ownership mismatch",
      );
    } else {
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
        "Synthetic programme assignment mismatch",
      );
    }
  }
  const campaign = await M.PartnerCampaign.findOne({
    where: { partner_programme_id: programme.id, campaign_key: key },
  });
  assert(
    campaign &&
      (await M.PartnerCohort.findOne({
        where: {
          partner_id: partner.id,
          partner_programme_id: programme.id,
          partner_campaign_id: campaign.id,
          cohort_key: key,
        },
      })),
    "Synthetic cohort mapping mismatch",
  );
}
async function seed() {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let programme = await M.PartnerProgramme.findOne({
    where: { programme_key: key },
  });
  if (!manifest) {
    assert(
      !programme,
      "Existing fixture has no private manifest; refusing credential replacement or data mutation. Restore the manifest or use a separate isolated database.",
    );
    manifest = {
      synthetic: true,
      version: 1,
      programmeKey: key,
      password: crypto.randomBytes(24).toString("hex"),
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
  }
  assert(
    manifest.synthetic === true &&
      manifest.programmeKey === key &&
      typeof manifest.password === "string" &&
      manifest.password.length >= 32,
    "Unexpected fixture manifest",
  );
  if (!programme) {
    await db.transaction(async (transaction) => {
      const create = (model, data) => model.create(data, { transaction });
      const partner = await create(M.Partner, {
        name: "Harbour Mutual (Synthetic Demo)",
        partner_type: "insurer",
        status: "active",
        reporting_mode: "aggregate_only",
      });
      programme = await create(M.PartnerProgramme, {
        partner_id: partner.id,
        programme_key: key,
        name: "Home Care Preview",
        status: "active",
        entitlement: { contentPack: { key: "insurer-home-care", version: 1 } },
        approved_content_refs: ["insurer-home-care@1:synthetic-preview-only"],
      });
      const campaign = await create(M.PartnerCampaign, {
        partner_programme_id: programme.id,
        campaign_key: key,
        name: "Autumn Home Care Preview",
        status: "active",
        acquisition_config: {
          eyebrow: "Harbour Mutual · synthetic demo",
          headline: "A clearer record of your home",
          homeownerPromise:
            "Choose useful home records and review practical actions, with your records under your control.",
        },
        consent_config: { version: "partner-acquisition-v1" },
      });
      const cohort = await create(M.PartnerCohort, {
        partner_id: partner.id,
        partner_programme_id: programme.id,
        partner_campaign_id: campaign.id,
        cohort_key: key,
        name: "Synthetic Home Care",
        status: "active",
        reporting_level: "aggregate_only",
      });
      const owner = await create(M.User, {
        email: "homeowner.insurer.demo@example.invalid",
        password: manifest.password,
        first_name: "Robin",
        last_name: "Demo",
        role: "user",
        is_verified: true,
      });
      const property = await create(M.Property, {
        property_type: "house",
        tenure: "freehold",
        lifecycle_status: "active",
        source_type: "system",
        source_ref: key,
        created_by_user_id: owner.id,
      });
      await create(M.PropertyAddress, {
        property_id: property.id,
        address_line_1: "1 Synthetic Harbour Lane",
        town_city: "Brighton",
        postcode: "BN1 1AA",
        country: "GB",
        is_current: true,
      });
      await create(M.PropertyPerson, {
        property_id: property.id,
        user_id: owner.id,
        relationship_type: "owner",
        permission_level: "admin",
        relationship_status: "active",
        is_primary: true,
      });
      await create(M.PropertyFact, {
        property_id: property.id,
        source_access: "property_shared",
        created_from: "manual",
        fact_namespace: "maintenance",
        fact_type: "next_service_due",
        value_json: { date: "2026-12-15" },
        display_value:
          "Synthetic boiler service date — confirm against your own record",
        verification_status: "user_confirmed",
        created_by_user_id: owner.id,
      });
      for (const role of ["analyst", "privacy_auditor"]) {
        const user = await create(M.User, {
          email: `${role}.insurer.demo@example.invalid`,
          password: manifest.password,
          role: "user",
          is_verified: true,
        });
        await create(M.PartnerProgrammeAccess, {
          partner_id: partner.id,
          partner_programme_id: programme.id,
          user_id: user.id,
          access_role: role,
          status: "active",
          granted_at: when,
        });
      }
      for (let i = 0; i < 10; i++) {
        const user = await create(M.User, {
          email: `participant.${i}.insurer.demo@example.invalid`,
          password: crypto.randomBytes(24).toString("hex"),
          role: "user",
          is_verified: true,
        });
        const member = await create(M.CohortMember, {
          partner_cohort_id: cohort.id,
          user_id: user.id,
          membership_status: "active",
          joined_at: when,
        });
        for (const scope of [
          "hometruth_processing",
          "aggregate_analytics",
          "partner_reporting",
        ])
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
            granted_at: when,
            recorded_at: when,
          });
        const event = (event_name) =>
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
            occurred_at: when,
          });
        await event("signup_completed");
        if (i < 5) {
          await event("tasks_generated");
          await event("task_completed");
        }
      }
    });
  }
  await validateIdentity(manifest, programme);
  assert.equal(programme.name, "Home Care Preview");
  const partner = await M.Partner.findByPk(programme.partner_id);
  assert.equal(partner.name, "Harbour Mutual (Synthetic Demo)");
  assert.equal(partner.partner_type, "insurer");
  const owner = await M.User.findOne({
    where: { email: "homeowner.insurer.demo@example.invalid" },
  });
  const property = await M.Property.findOne({ where: { source_ref: key } });
  await Tasks.generateTasksForProperty(owner.id, property.id);
  const complete = {
    ...manifest,
    programmeId: programme.id,
    month: "2026-10",
    inviteCode: key,
    homeownerEmail: owner.email,
    propertyId: property.id,
    analystEmail: "analyst.insurer.demo@example.invalid",
    auditorEmail: "privacy_auditor.insurer.demo@example.invalid",
  };
  const temporary = manifestPath + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(complete, null, 2), {
    mode: 0o600,
  });
  fs.renameSync(temporary, manifestPath);
  console.log(
    "Synthetic insurer preview seeded; private credentials saved to .investor-demo/insurer-pack.json. Real reporting approval unchanged.",
  );
}
const lock = path.join(directory, "insurer-pack.lock");
let locked = false;
(async () => {
  if (process.argv[2] === "verify") {
    const owner = await M.User.findOne({
      where: { email: "homeowner.insurer.demo@example.invalid" },
    });
    const programme = await M.PartnerProgramme.findOne({
      where: { programme_key: key },
    });
    assert(owner && programme);
    const events = await M.PilotEvent.findAll({
      where: {
        user_id: owner.id,
        partner_programme_id: programme.id,
        event_name: ["task_dismissed", "task_completed", "task_not_relevant"],
      },
    });
    assert(
      events.length > 0,
      "Owner task action must emit ordinary programme analytics",
    );
    assert(
      events.every(
        (e) =>
          e.partner_context_allowed &&
          e.consent_scope === "aggregate_analytics" &&
          e.source_model === "PropertyTask" &&
          e.source_id,
      ),
    );
    assert(
      events.every((e) =>
        new Date(e.occurred_at).toISOString().startsWith("2026-12"),
      ),
      "Current action stays in December; never backdated into October",
    );
    console.log(
      "PASS consented operational task action → scoped PilotEvent; current action is outside October evidence window.",
    );
  } else if (process.argv[2] === "validate") {
    const manifest = JSON.parse(fs.readFileSync(manifestPath));
    assert(
      manifest.synthetic === true &&
        manifest.programmeKey === key &&
        Number.isSafeInteger(manifest.programmeId),
    );
    const programme = await M.PartnerProgramme.findOne({
      where: { programme_key: key, id: manifest.programmeId },
    });
    await validateIdentity(manifest, programme);
    process.stdout.write(String(programme.id));
  } else {
    assert.equal(
      process.argv[2],
      "seed",
      "Usage: node scripts/investor-demo/insurer-pack.js seed|validate",
    );
    fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    locked = true;
    await seed();
  }
})()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (locked) fs.unlinkSync(lock);
    await db.close();
  });
