const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");
const { fixture } = require("./fixtures/devicePilot");
const Device = require("../services/devicePilotContract");
const Water = require("../services/waterPilotContract"),
  Contract = require("../services/partnerEvidenceContract");
function service(options = {}) {
  const data = fixture(),
    grant = {
      id: 3,
      partner_id: 7,
      partner_programme_id: 1,
      Partner: { reporting_mode: "aggregate_only" },
      PartnerProgramme: { id: 1, name: "Synthetic programme" },
    };
  const members = data.observations.map((e) => ({
    id: e.cohort_member_id,
    user_id: e.user_id,
    partner_cohort_id: 10,
    property_id: e.property_id,
    joined_at: "2026-10-01T00:00:00Z",
  }));
  const consents = members.flatMap((m, i) =>
    ["hometruth_processing", "aggregate_analytics", "partner_reporting"].map(
      (scope, j) => ({
        id: i * 3 + j + 1,
        cohort_member_id: m.id,
        user_id: m.user_id,
        partner_cohort_id: 10,
        consent_scope: scope,
        status: options.withdrawn === m.id ? "withdrawn" : "granted",
        recorded_at: "2026-10-01T00:00:00Z",
        granted_at: "2026-10-01T00:00:00Z",
      }),
    ),
  );
  let authCalls = 0,
    consentCalls = 0,
    taskCalls = 0;
  const audits = [];
  class AccessError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.status = status;
    }
  }
  const Access = {
    Error: AccessError,
    authorize: async (user, programme, capability) => {
      authCalls++;
      if (options.deny || (options.revoke && authCalls === 2))
        throw new AccessError("Forbidden", 403);
      if (options.definitionsOnly && capability !== "programme:view")
        throw new AccessError("Forbidden", 403);
      return grant;
    },
  };
  const clone = structuredClone;
  const models = {
    PartnerCampaign: {
      findAll: async () => [
        { id: 2, name: "Water", campaign_key: Device.CAMPAIGN_KEY },
        { id: 3, name: "Other", campaign_key: "other" },
      ],
    },
    PartnerCohort: {
      findAll: async () => [{ id: 10, partner_campaign_id: 2 }],
    },
    CohortMember: { findAll: async () => clone(members) },
    ConsentRecord: {
      findAll: async () => {
        consentCalls++;
        const rows = clone(consents);
        if (options.consentRace && consentCalls === 2)
          rows[0].status = "withdrawn";
        return rows;
      },
    },
    PilotEvent: {
      findAll: async ({ where }) =>
        data.observations
          .filter((e) => where.cohort_member_id.includes(e.cohort_member_id))
          .map((e) => ({
            ...clone(e),
            event_name: Device.EVENT,
            partner_campaign_id: options.wrongCampaign ? 3 : 2,
            partner_cohort_id: 10,
          })),
    },
    HomeItem: {
      findAll: async () => {
        taskCalls++;
        const rows = clone(data.items);
        if (options.sourceRace && taskCalls === 2) rows[0].record = {};
        return rows;
      },
    },
    HomeItemEvidence: { findAll: async () => clone(data.links) },
    UserDocument: { findAll: async () => clone(data.documents) },
    PartnerAccessAuditEvent: { create: async (row) => audits.push(row) },
  };
  const sandbox = {
    module: { exports: {} },
    process: {
      env: {
        PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS:
          options.approval === false ? "" : "1",
      },
    },
    require: (id) =>
      id === "../models/homeItem"
        ? models.HomeItem
        : id === "../models/homeItemEvidence"
          ? models.HomeItemEvidence
          : id === "../models/userDocument"
            ? models.UserDocument
            : id === "../models"
              ? models
              : id === "./partnerAccessService"
                ? Access
                : id === "./partnerEvidenceContract"
                  ? Contract
                  : id === "./waterPilotContract"
                    ? Water
                    : id === "./devicePilotContract"
                      ? Device
                      : require(id),
  };
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, "../services/partnerEvidenceService.js"),
      "utf8",
    ),
    sandbox,
  );
  return { api: sandbox.module.exports, audits };
}
test("authenticated report and independent export return safe campaign-scoped computed aggregate", async () => {
  const { api, audits } = service();
  for (const exporting of [false, true]) {
    const r = await api.report(
      50,
      1,
      { month: "2026-11", campaignId: "2" },
      exporting,
    );
    assert.equal(r.partitions.length, 1);
    assert.equal(
      r.partitions[0].devicePilot.metrics.find((m) => m.key === "repaired")
        .count,
      10,
    );
    assert.equal(r.partitions[0].devicePilot.costs.total, 5200);
    assert(!JSON.stringify(r).includes("cohort_member_id"));
    assert(!JSON.stringify(r).includes("property_id"));
  }
  assert.deepEqual(
    audits.map((a) => a.action),
    ["report:view", "report:export"],
  );
  const all = await api.report(50, 1, { month: "2026-11" });
  assert.equal(all.partitions.length, 2);
  assert(!("devicePilot" in all.partitions[1]));
});
test("withdrawal and source/campaign mismatch cannot release reconstructed small categories", async () => {
  for (const options of [{ withdrawn: 36 }, { wrongCampaign: true }]) {
    const { api } = service(options);
    const r = await api.report(50, 1, { month: "2026-11", campaignId: "2" });
    const p = r.partitions[0].devicePilot;
    assert(["suppressed", "no_data"].includes(p.state));
    assert.equal(p.metrics.length, 0);
    assert.equal(p.costs, null);
  }
});
test("approval, role, revocation, consent/source races, dates and campaign scope remain enforced", async () => {
  assert.equal(
    (await service({ approval: false }).api.report(50, 1, { month: "2026-11" }))
      .state,
    "approval_required",
  );
  for (const options of [
    { deny: true },
    { definitionsOnly: true },
    { revoke: true },
    { consentRace: true },
    { sourceRace: true },
  ])
    await assert.rejects(() =>
      service(options).api.report(50, 1, { month: "2026-11" }, true),
    );
  await assert.rejects(() => service().api.report(50, 1, { month: "2099-10" }));
  await assert.rejects(() =>
    service().api.report(50, 1, { month: "2026-11", campaignId: "99" }),
  );
});

test("privacy auditors may inspect device definitions but not observations", async () => {
  const { api } = service({ definitionsOnly: true });
  const definitions = await api.definitions(50, 1);
  assert.equal(definitions.devicePilot.version, Device.VERSION);
  assert(!JSON.stringify(definitions).includes('households":20'));
  await assert.rejects(() => api.report(50, 1, { month: "2026-11" }));
});
