"use strict";
const { isDeepStrictEqual } = require("node:util");
const Journey = require("./deviceJourneyContract");
const VERSION = "device-pilot-v1",
  CAMPAIGN_KEY = "kan60-leakbot-device-v1",
  EVENT = "device_pilot_observation";
const LABELS = {
  installed: "Installed devices",
  suspectedAlert: "Homes with a suspected continuous-flow alert",
  investigated: "Homes investigated",
  confirmedLeak: "Homes with a plumber-recorded fault",
  repaired: "Repairs among alerted homes",
  noLeakFound: "Investigated: no leak found",
  closed: "Closed investigations",
  unresolved: "Unresolved investigations",
  noAlert: "Homes recorded with no alert",
};
function definitions() {
  return {
    version: VERSION,
    syntheticOnly: true,
    unit: "distinct current-consented device households",
    period:
      "Complete UTC month only; owner December example is separate from the November cohort.",
    privacy:
      "Minimum 10 households. Any positive category/cell/complement below 5 withholds the complete device block, including costs and operational decision.",
    interpretation:
      "Persisted synthetic installation, suspected alert, plumber investigation, repair and closure documents. No hardware/vendor connection, fault pinpointing, automatic shutoff, claims saving or causal effectiveness is established.",
  };
}
function aggregate(memberIds, observations, items, links, documents, month) {
  const base = {
    version: VERSION,
    synthetic: true,
    label: "LeakBot synthetic device pilot",
    observationMonth: month,
    ownerIllustrationMonth: "2026-12",
    denominator:
      "Distinct eligible households with one complete source-backed device observation for this month. No-alert is an explicit scenario, never inferred from missing data.",
  };
  const empty = (state, reason) => ({
    ...base,
    state,
    eligibleHouseholds: null,
    metrics: [],
    costs: null,
    decision: null,
    limitations: [reason],
  });
  const eligible = new Set(memberIds),
    byItem = new Map(items.map((i) => [i.id, i])),
    byDoc = new Map(documents.map((d) => [d.id, d]));
  const start = new Date(month + "-01T00:00:00Z"),
    end = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1),
    );
  const candidates = observations.filter((o) =>
      eligible.has(o.cohort_member_id),
    ),
    seenMember = new Set(),
    seenHome = new Set(),
    rows = [];
  for (const row of candidates) {
    const item = byItem.get(row.source_id),
      m = row.metadata,
      j = item?.record?.deviceJourney;
    if (
      !item ||
      item.archived ||
      item.property_id !== row.property_id ||
      item.created_by_user_id !== row.user_id ||
      row.source_model !== "HomeItem" ||
      !Journey.valid(j) ||
      !m ||
      m.version !== VERSION ||
      m.synthetic !== true ||
      m.fixtureKey !== CAMPAIGN_KEY ||
      !isDeepStrictEqual(item.record.devicePilotObservation, m) ||
      m.outcome !== j.outcome ||
      seenMember.has(row.cohort_member_id) ||
      seenHome.has(row.property_id)
    )
      return empty(
        "suppressed",
        "Incomplete or ambiguous source evidence; all device counts and costs are withheld.",
      );
    const times = j.events.map((e) => new Date(e.occurredAt));
    if (
      times.some(
        (t) => t < start || t >= end || t > new Date(row.occurred_at),
      ) ||
      !row.occurred_at
    )
      return empty(
        "suppressed",
        "Source dates do not support this complete-month observation.",
      );
    for (const e of j.events) {
      const link = links.find(
        (l) =>
          l.id === e.evidenceId &&
          l.item_id === item.id &&
          l.match_status === "user_confirmed",
      );
      const doc = link && byDoc.get(link.user_document_id),
        proof = doc?.ai_analysis?.deviceEvidence;
      if (
        !doc ||
        !doc.is_active ||
        doc.status !== "ready" ||
        doc.user_id !== row.user_id ||
        proof?.synthetic !== true ||
        proof.eventId !== e.id ||
        proof.type !== e.type ||
        proof.occurredAt !== e.occurredAt ||
        !isDeepStrictEqual(proof.costs, e.costs)
      )
        return empty(
          "suppressed",
          "A device evidence source is unavailable; the complete device block is withheld.",
        );
    }
    for (const key of [
      "installationCostPence",
      "supportCostPence",
      "investigationCostPence",
      "repairCostPence",
    ])
      if (!Number.isSafeInteger(m[key]) || m[key] < 0 || m[key] > 1000000)
        return empty(
          "suppressed",
          "Cost sources are incomplete; no device comparison is disclosed.",
        );
    for (const key of [
      "installationCostPence",
      "supportCostPence",
      "investigationCostPence",
      "repairCostPence",
    ])
      if (
        j.events.some(
          (e) => !Number.isSafeInteger(e.costs?.[key]) || e.costs[key] < 0,
        ) ||
        j.events.reduce((total, e) => total + e.costs[key], 0) !== m[key]
      )
        return empty(
          "suppressed",
          "Cost evidence does not match the observation.",
        );
    if (
      (m.outcome === "no_alert" && m.investigationCostPence !== 0) ||
      (m.outcome !== "repaired" && m.repairCostPence !== 0)
    )
      return empty("suppressed", "Costs do not match the source outcome.");
    seenMember.add(row.cohort_member_id);
    seenHome.add(row.property_id);
    rows.push(row);
  }
  if (rows.length < 10)
    return empty(
      rows.length ? "suppressed" : "no_data",
      "No eligible complete source population meets the reporting threshold.",
    );
  const n = rows.length,
    counts = {
      installed: n,
      suspectedAlert: rows.filter((r) => r.metadata.outcome !== "no_alert")
        .length,
      investigated: rows.filter((r) => r.metadata.outcome !== "no_alert")
        .length,
      confirmedLeak: rows.filter((r) => r.metadata.outcome === "repaired")
        .length,
      repaired: rows.filter((r) => r.metadata.outcome === "repaired").length,
      noLeakFound: rows.filter((r) => r.metadata.outcome === "no_leak_found")
        .length,
      closed: rows.filter((r) =>
        ["repaired", "no_leak_found"].includes(r.metadata.outcome),
      ).length,
      unresolved: rows.filter((r) => r.metadata.outcome === "unresolved")
        .length,
      noAlert: rows.filter((r) => r.metadata.outcome === "no_alert").length,
    };
  const metrics = Object.entries(counts).map(([key, count]) => {
    const denominator = key === "repaired" ? counts.suspectedAlert : n;
    return {
      key,
      label: LABELS[key],
      state: denominator ? "measured" : "unmeasured",
      count: denominator ? count : null,
      rate: denominator ? Math.round((count / denominator) * 1000) / 10 : null,
      denominator,
      denominatorLabel:
        key === "repaired" ? "alerted homes" : "eligible device homes",
    };
  });
  if (
    metrics.some(
      (m) =>
        m.state === "measured" &&
        ((m.count > 0 && m.count < 5) ||
          (m.denominator - m.count > 0 && m.denominator - m.count < 5)),
    )
  )
    return empty(
      "suppressed",
      "Small categories or complements are protected. Counts, costs and decisions are withheld together to prevent reconstruction.",
    );
  const sum = (key) =>
    rows.reduce((total, r) => total + r.metadata[key], 0) / 100;
  const costs = {
    state: "measured",
    currency: "GBP",
    installation: sum("installationCostPence"),
    support: sum("supportCostPence"),
    investigation: sum("investigationCostPence"),
    repair: sum("repairCostPence"),
  };
  costs.total =
    costs.installation + costs.support + costs.investigation + costs.repair;
  const unresolved = counts.unresolved;
  return {
    ...base,
    state: "available",
    eligibleHouseholds: n,
    metrics,
    costs,
    decision: {
      key: unresolved ? "follow_up_unresolved" : "bounded_operations_test",
      title: unresolved
        ? "Follow up unresolved cases before widening the pilot"
        : "Keep a bounded operational test; no savings conclusion",
      reason: unresolved
        ? `${unresolved} unresolved investigations need operational follow-up. Resolve or explicitly hand over these cases before adding households.`
        : "These operational records support a further limited workflow test, not broad rollout or claims-saving conclusions.",
      nextCohortMaximum: unresolved ? null : 100,
      conditions: [
        "Assign an accountable follow-up owner and next contact for each unresolved case within the operational team; no household targeting is available in this sponsor report.",
        "Audit alert-to-investigation and repair evidence, delivery cost and customer experience before considering expansion.",
        "Any further cohort requires product/privacy approval and a predefined comparator; no vendor or device effectiveness is demonstrated.",
      ],
    },
    limitations: [
      "Reconstructed synthetic source records, not live LeakBot telemetry or a manufacturer performance claim.",
      "The demonstration device is clamped on incoming mains. A suspected continuous-flow/hidden-leak alert does not pinpoint the fault or automatically close a valve. A plumber investigation supplies the fault and repair evidence.",
      "Each home has exactly one source outcome: no alert, repaired, no leak found or unresolved. No leak found is not classified as a false alarm.",
      "Costs are simulated installation, support, investigation and repair spending. Avoided claims, financial return, premiums, device sensitivity and causal prevention are unmeasured.",
      "November cohort figures are separate from the December homeowner illustration. Current consent and source availability may change regenerated reports; downloaded copies cannot be recalled.",
    ],
  };
}
module.exports = { VERSION, CAMPAIGN_KEY, EVENT, definitions, aggregate };
