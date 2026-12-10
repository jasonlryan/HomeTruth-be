"use strict";
const { isDeepStrictEqual } = require("node:util");
const VERSION = "water-readiness-v1";
const CAMPAIGN_KEY = "kan59-water-readiness-v1";
const EVENT = "water_pilot_observation";
const MIN_GROUP = 10,
  MIN_CELL = 5;
const cell = (count, total) => {
  const hidden =
    (count > 0 && count < MIN_CELL) ||
    (total - count > 0 && total - count < MIN_CELL);
  return {
    state: hidden ? "suppressed" : "measured",
    count: hidden ? null : count,
    rate: hidden ? null : Math.round((count / total) * 1000) / 10,
  };
};
const wilson = (n, d) => {
  const z = 1.96,
    p = n / d,
    den = 1 + (z * z) / d,
    c = (p + (z * z) / (2 * d)) / den,
    h = (z * Math.sqrt((p * (1 - p)) / d + (z * z) / (4 * d * d))) / den;
  return [c - h, c + h];
};
function aggregate(memberIds, observations, tasks, month) {
  const start = new Date(month + "-01T00:00:00.000Z");
  const end = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1),
  );
  const eligible = new Set(memberIds),
    byTask = new Map(tasks.map((t) => [t.id, t]));
  const byMember = new Map();
  for (const row of observations) {
    if (!eligible.has(row.cohort_member_id)) continue;
    const m = row.metadata,
      task = byTask.get(row.source_id);
    if (
      !m ||
      !task?.metadata ||
      !isDeepStrictEqual(task.metadata.waterPilotObservation, m) ||
      !Number.isFinite(new Date(m.assessedAt).getTime()) ||
      new Date(m.assessedAt) < start ||
      new Date(m.assessedAt) >= end ||
      !row.occurred_at ||
      new Date(m.assessedAt) > new Date(row.occurred_at) ||
      typeof m.locatedStopTap !== "boolean" ||
      typeof m.safeNextStep !== "boolean" ||
      typeof m.unresolvedIssue !== "boolean" ||
      (m.evidence !== "needs_help") !==
        (m.locatedStopTap && m.safeNextStep && !m.unresolvedIssue) ||
      m.version !== VERSION ||
      m.synthetic !== true ||
      !["guided", "usual"].includes(m.arm) ||
      !["evidenced", "homeowner_reported", "needs_help"].includes(m.evidence) ||
      ![
        "none",
        "cannot_locate",
        "cannot_operate",
        "needs_professional",
      ].includes(m.helpReason) ||
      (m.evidence === "needs_help") !== (m.helpReason !== "none") ||
      !Number.isSafeInteger(m.deliveryCostPence) ||
      m.deliveryCostPence < 0 ||
      m.deliveryCostPence > 1000000 ||
      row.source_model !== "PropertyTask" ||
      !task ||
      task.property_id !== row.property_id ||
      task.assigned_user_id !== row.user_id ||
      !String(task.generation_key || "").startsWith(CAMPAIGN_KEY + ":") ||
      !row.property_id
    )
      continue;
    if (!byMember.has(row.cohort_member_id))
      byMember.set(row.cohort_member_id, []);
    byMember.get(row.cohort_member_id).push(row);
  }
  // Ambiguous duplicate observations or shared homes never inflate household readiness.
  const singles = [...byMember.values()]
    .filter((rows) => rows.length === 1)
    .map((rows) => rows[0]);
  const homeCounts = new Map();
  singles.forEach((r) =>
    homeCounts.set(r.property_id, (homeCounts.get(r.property_id) || 0) + 1),
  );
  const rows = singles.filter((r) => homeCounts.get(r.property_id) === 1);
  const base = {
    version: VERSION,
    synthetic: true,
    label: "Synthetic escape-of-water pilot",
    observationMonth: month,
    unit: "distinct eligible households",
    denominator:
      "Each arm counts distinct current-consented household enrolments with exactly one valid source-backed assessment during this UTC month. Missing assessments and duplicate enrolments/homes are excluded, not classified as failures.",
    readinessDefinition:
      "A dated synthetic assessment records that the household can locate its stop tap, choose a safe next step and has no unresolved help issue. Readiness is assessed within the observation month, not assumed from a reminder or service certificate.",
  };
  if (rows.length < MIN_GROUP)
    return {
      ...base,
      state: rows.length ? "suppressed" : "no_data",
      arms: [],
      comparison: null,
      decision: null,
      limitations: [
        "Insufficient eligible source observations; no household or arm counts are disclosed.",
      ],
    };
  if (
    ["guided", "usual"].some(
      (arm) => rows.filter((r) => r.metadata.arm === arm).length < MIN_GROUP,
    )
  )
    return {
      ...base,
      state: "suppressed",
      arms: [],
      comparison: null,
      decision: null,
      limitations: [
        "An arm is below the minimum reporting population; all comparative observations are withheld.",
      ],
    };
  const definitions = {
    evidenced: "Simulated checklist evidence",
    homeowner_reported: "Homeowner-reported readiness",
    needs_help: "Needs help",
    none: "No help requested",
    cannot_locate: "Cannot locate stop tap",
    cannot_operate: "Cannot operate stop tap",
    needs_professional: "Needs professional help",
  };
  const internal = [];
  const arms = ["guided", "usual"].map((key) => {
    const a = rows.filter((r) => r.metadata.arm === key),
      n = a.length;
    if (n < MIN_GROUP)
      return {
        key,
        label: key === "guided" ? "Guided journey" : "Usual journey",
        state: n ? "suppressed" : "no_data",
        households: null,
        readiness: null,
        evidence: [],
        helpReasons: [],
        deliveryCost: null,
      };
    const ready = a.filter((r) => r.metadata.evidence !== "needs_help").length;
    const readiness = cell(ready, n);
    const evidence = ["evidenced", "homeowner_reported", "needs_help"].map(
      (k) => ({
        key: k,
        label: definitions[k],
        ...cell(a.filter((r) => r.metadata.evidence === k).length, n),
      }),
    );
    const helpReasons = [
      "none",
      "cannot_locate",
      "cannot_operate",
      "needs_professional",
    ].map((k) => ({
      key: k,
      label: definitions[k],
      ...cell(a.filter((r) => r.metadata.helpReason === k).length, n),
    }));
    const cost = a.reduce((s, r) => s + r.metadata.deliveryCostPence, 0) / 100;
    internal.push({ key, n, ready, cost, readiness });
    // Cost and comparisons can reconstruct hidden outcomes; withhold derived fields if any cell is hidden.
    const complete = [readiness, ...evidence, ...helpReasons].every(
      (c) => c.state === "measured",
    );
    return {
      key,
      label: key === "guided" ? "Guided journey" : "Usual journey",
      state: "available",
      households: n,
      readiness,
      evidence,
      helpReasons,
      deliveryCost: complete
        ? { state: "measured", currency: "GBP", amount: cost }
        : { state: "suppressed", currency: "GBP", amount: null },
    };
  });
  if (arms.some((a) => a.deliveryCost?.state !== "measured"))
    return {
      ...base,
      state: "suppressed",
      arms: [],
      comparison: null,
      decision: null,
      limitations: [
        "Small outcome, evidence or help-reason cells or complements are protected. The whole comparison is withheld to prevent reconstruction across categories.",
      ],
    };
  let comparison = {
    state: "suppressed",
    readinessDifferencePercentagePoints: null,
    uncertainty95: null,
    additionalReadyHouseholds: null,
    incrementalDeliveryCost: null,
    costPerAdditionalReadyHousehold: null,
  };
  let decision = {
    key: "insufficient_evidence",
    title: "Do not expand on this evidence",
    reason:
      "Protected, incomplete or unequal comparison groups prevent a defensible incremental comparison.",
    nextCohortMaximum: null,
    conditions: [],
  };
  if (
    internal.length === 2 &&
    arms.every((a) => a.deliveryCost?.state === "measured") &&
    internal[0].n === internal[1].n
  ) {
    const [g, u] = internal,
      difference = g.ready / g.n - u.ready / u.n,
      additional = g.ready - u.ready,
      cost = g.cost - u.cost;
    const [gl, gh] = wilson(g.ready, g.n),
      [ul, uh] = wilson(u.ready, u.n);
    // Newcombe interval for two independent proportions; uncertainty is descriptive, not causal evidence.
    const low =
      difference -
      Math.sqrt((g.ready / g.n - gl) ** 2 + (uh - u.ready / u.n) ** 2);
    const high =
      difference +
      Math.sqrt((gh - g.ready / g.n) ** 2 + (u.ready / u.n - ul) ** 2);
    comparison = {
      state: "measured",
      readinessDifferencePercentagePoints: Math.round(difference * 1000) / 10,
      uncertainty95: {
        lower: Math.round(low * 1000) / 10,
        upper: Math.round(high * 1000) / 10,
        method:
          "Newcombe 95% interval from Wilson score intervals; descriptive, not causal",
      },
      additionalReadyHouseholds: additional,
      incrementalDeliveryCost: { currency: "GBP", amount: cost },
      costPerAdditionalReadyHousehold:
        additional > 0
          ? {
              currency: "GBP",
              amount: Math.round((cost / additional) * 100) / 100,
            }
          : null,
    };
    const unitCost = comparison.costPerAdditionalReadyHousehold?.amount;
    const withinIllustrativeBudget = additional > 0 && unitCost <= 150;
    decision = {
      key:
        additional <= 0
          ? "revise_test"
          : withinIllustrativeBudget
            ? "bounded_test"
            : "do_not_expand",
      title:
        additional <= 0
          ? "Revise the journey; do not expand"
          : withinIllustrativeBudget
            ? "Continue a bounded test; hold broad rollout"
            : "Do not expand at this simulated delivery cost",
      reason:
        additional <= 0
          ? "The simulated guided journey records no additional ready households."
          : withinIllustrativeBudget
            ? "A positive simulated difference and illustrative economics support learning through another limited test. The interval includes no improvement, so impact and value for money remain unestablished."
            : "The simulated cost per additional ready household exceeds the illustrative scenario ceiling. Redesign delivery and retest before considering expansion.",
      nextCohortMaximum: withinIllustrativeBudget ? 100 : null,
      economicsAssumption: {
        currency: "GBP",
        maximumCostPerAdditionalReadyHousehold: 150,
        approved: false,
        label: "Illustrative scenario ceiling, not an approved insurer budget",
      },
      conditions: [
        "Pre-register the readiness definition, evidence checks, success target and an approved cost ceiling before the next test.",
        "Compare the usual journey and real delivery costs; offer appropriate help and stop unsafe attempts.",
        "A next test is capped at 100 households only after product/privacy approval; no broad rollout or funding is approved.",
      ],
    };
  }
  return {
    ...base,
    state: "available",
    arms,
    comparison,
    decision,
    limitations: [
      "Reconstructed synthetic fixture observations, not observed customer activity. No random allocation or causal effect is claimed.",
      "Readiness means the recorded ability to locate a stop tap and choose a safe next step; reported and evidenced readiness remain distinct. It is not proof a tap was operated or a leak prevented.",
      "Each household has one mutually exclusive readiness evidence category and one mutually exclusive help reason. Zero cells remain visible; small cells and complements are protected.",
      "Current consent and membership filter this historical month. Duplicate observations and shared homes are excluded; missing observations are not failures.",
      "Delivery cost is simulated GBP delivery/support cost, not claim savings. Cost per additional ready household is an arithmetic difference for equal-sized arms; uncertainty crossing zero makes it unstable.",
      "Claims frequency, claims severity, escaped-water incidents, insured exposure, device performance, premiums and long-term outcomes are not measured. Service reminders are not water-prevention evidence.",
      "The proposed maximum of 100 households is a bounded next-test design, not funding, launch or privacy approval.",
    ],
  };
}
function definitions() {
  return {
    version: VERSION,
    syntheticOnly: true,
    unit: "distinct current-consented households with one valid source assessment",
    outcome:
      "Locate the stop tap, choose a safe next step and have no unresolved help issue; no physical tap operation or leak prevention is established.",
    evidence:
      "Simulated checklist evidence and reconstructed homeowner report are distinct. Neither is independently verified real-world action.",
    privacy:
      "Minimum 10 per arm. Any positive cell or complement below 5 withholds the whole water block, including derived costs and comparisons.",
    comparison:
      "Equal-sized arms only; Newcombe 95% interval from Wilson score limits. Synthetic non-random allocation is not causal evidence.",
    economics:
      "Simulated delivery/support GBP cost; incremental cost per additional ready household. GBP150 ceiling is illustrative and unapproved.",
  };
}
module.exports = { VERSION, CAMPAIGN_KEY, EVENT, aggregate, cell, definitions };
