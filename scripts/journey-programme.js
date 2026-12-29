// Isolated integration data, matching the existing measured and suppressed cohorts.
const crypto = require("node:crypto");
const M = require("../models");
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

module.exports = async (db) => {
  if (
    process.env.DB_HOST !== "127.0.0.1" ||
    !/^kan64_/.test(process.env.DB_NAME) ||
    process.env.APP_ENV !== "test"
  )
    throw Error("Isolated fixture only");
  const seed = crypto.randomUUID().slice(0, 8);
  return db.transaction((t) =>
    createFixture(t, crypto.randomUUID(), "sample-" + seed, seed),
  );
};
