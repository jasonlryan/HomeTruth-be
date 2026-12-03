"use strict";

// Public editorial content only. Selection grants no access and changes no consent,
// task-generation, evidence eligibility, suppression or approval policy.
const packs = {
  "insurer-home-care@1": {
    key: "insurer-home-care",
    version: 1,
    partnerType: "insurer",
    title: "Your home care starting point",
    status: "synthetic_preview",
    introduction:
      "Choose the records that help you care for your home. These suggestions are optional and are not insurance requirements.",
    boundary:
      "Your sponsor cannot see your documents, home facts, actions or conversations. Optional reporting permissions contribute only to thresholded group measures. This preview makes no claims about cover, premiums or claims outcomes.",
    documentPrompts: [
      {
        key: "policy",
        title: "Insurance policy",
        explanation:
          "Keep your own policy wording accessible so you can check cover and exclusions with your insurer.",
        source: "hometruth-editorial-v1",
      },
      {
        key: "renewal",
        title: "Renewal notice",
        explanation:
          "Keep your notice and review its dates and terms yourself. No renewal date is inferred from joining this programme.",
        source: "hometruth-editorial-v1",
      },
      {
        key: "epc",
        title: "Energy Performance Certificate",
        explanation:
          "Keep an existing EPC to understand its energy rating and recommendations. Joining does not require a new assessment.",
        source: "govuk-epc",
      },
      {
        key: "survey",
        title: "Home survey",
        explanation:
          "Keep any survey you already have and review its recommendations in their original context.",
        source: "hometruth-editorial-v1",
      },
      {
        key: "service",
        title: "Service certificate or record",
        explanation:
          "Keep the engineer's service record. For gas appliances, HSE advises at least annual servicing by a Gas Safe registered engineer.",
        source: "hse-homeowner-gas",
      },
      {
        key: "maintenance",
        title: "Maintenance records",
        explanation:
          "Keep invoices and dated notes about work you chose to arrange. A saved record is not proof of policy compliance.",
        source: "hometruth-editorial-v1",
      },
    ],
    actionPrompts: [
      {
        key: "service-review",
        title: "Review a recorded service date",
        explanation:
          "An existing saved service date can create a review action in your home. Confirm the date against your own record; ask a qualified engineer about work needed.",
        source: "hse-homeowner-gas",
        rule: "existing_property_fact_service_due",
        interpretation:
          "HomeTruth uses the recorded date as a review prompt; HSE guidance does not supply an appliance-specific due date.",
      },
      {
        key: "survey-review",
        title: "Review a survey recommendation",
        explanation:
          "Read the source passage before deciding whether to create a follow-up. You can dismiss an action or mark it not relevant.",
        source: "hometruth-editorial-v1",
        rule: "owner_selected_survey_follow_up",
        interpretation:
          "A follow-up records your decision; it does not confirm a defect or completed maintenance.",
      },
    ],
    sources: [
      {
        key: "hse-homeowner-gas",
        label: "HSE — Gas safety for homeowners",
        url: "https://www.hse.gov.uk/gas/domestic/faqownerocc.htm",
        reviewedOn: "2026-12-03",
        approval: "source_checked_for_synthetic_preview",
      },
      {
        key: "govuk-epc",
        label: "GOV.UK — Energy Performance Certificates",
        url: "https://www.gov.uk/selling-a-home/energy-performance-certificates",
        reviewedOn: "2026-12-03",
        approval: "source_checked_for_synthetic_preview",
      },
      {
        key: "hometruth-editorial-v1",
        label: "HomeTruth editorial suggestions",
        url: null,
        reviewedOn: "2026-12-03",
        approval: "product_approval_pending",
        interpretation:
          "Optional record-keeping suggestions; no external authority requires these uploads.",
      },
    ],
    reporting: {
      contract: "partner-evidence-v1",
      interpretation:
        "Recorded programme engagement only. Task engagement includes completion, dismissal and not-relevant responses; it is not a maintenance completion or prevention measure.",
      realPartnerApproval: "pending",
    },
  },
};

function getPartnerContentPack({ partnerType, entitlement } = {}) {
  const selection = entitlement?.contentPack;
  if (
    !selection ||
    typeof selection.key !== "string" ||
    !Number.isInteger(selection.version)
  )
    return null;
  const pack = packs[`${selection.key}@${selection.version}`];
  if (!pack || pack.partnerType !== partnerType) return null;
  // Callers cannot mutate the process-wide curated registry.
  return JSON.parse(JSON.stringify(pack));
}
module.exports = { getPartnerContentPack };
