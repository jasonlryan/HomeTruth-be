const test = require("node:test");
const assert = require("node:assert/strict");
const { getPartnerContentPack } = require("../services/partnerContentPacks");
const {
  buildAcquisitionPresentation,
  normalizeConsentConfig,
} = require("../services/partnerAcquisitionContract");
const selection = { contentPack: { key: "insurer-home-care", version: 1 } };
test("pack requires an explicit version and matching partner type; no implicit insurer default", () => {
  for (const input of [
    {},
    { partnerType: "insurer" },
    { partnerType: "other", entitlement: selection },
    {
      partnerType: "insurer",
      entitlement: { contentPack: { key: "insurer-home-care", version: 2 } },
    },
    {
      partnerType: "insurer",
      entitlement: { contentPack: { key: "insurer-home-care", version: "1" } },
    },
  ])
    assert.equal(getPartnerContentPack(input), null);
});
test("shared onboarding serves only curated public content and preserves optional consent", () => {
  const presentation = buildAcquisitionPresentation({
    partner: { name: "Demo", partner_type: "insurer" },
    programme: { entitlement: selection },
    campaign: {},
    cohort: {},
  });
  assert.equal(presentation.contentPack.documentPrompts.length, 6);
  assert.equal(
    presentation.contentPack.reporting.contract,
    "partner-evidence-v1",
  );
  assert.deepEqual(
    presentation.consentContract.scopes.map(({ scope, required }) => ({
      scope,
      required,
    })),
    normalizeConsentConfig().scopes.map(({ scope, required }) => ({
      scope,
      required,
    })),
  );
  assert.equal(
    presentation.contentPack.reporting.realPartnerApproval,
    "pending",
  );
  const sources = new Set(presentation.contentPack.sources.map((s) => s.key));
  for (const p of [
    ...presentation.contentPack.documentPrompts,
    ...presentation.contentPack.actionPrompts,
  ])
    assert(sources.has(p.source));
  const pack = getPartnerContentPack({
    partnerType: "insurer",
    entitlement: selection,
  });
  pack.documentPrompts.length = 0;
  assert.equal(
    getPartnerContentPack({ partnerType: "insurer", entitlement: selection })
      .documentPrompts.length,
    6,
  );
});
