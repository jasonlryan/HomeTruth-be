const { test } = require("node:test"),
  assert = require("node:assert/strict");
const W = require("../services/waterPilotContract");
const { fixture } = require("./fixtures/waterPilot");
function aggregate(f) {
  return W.aggregate(f.ids, f.events, f.tasks, "2026-10");
}
function mutate(f, i, change) {
  Object.assign(f.events[i].metadata, change);
  f.tasks[i].metadata.waterPilotObservation = structuredClone(
    f.events[i].metadata,
  );
}
test("hand-counted synthetic outcomes, help reasons, evidence, costs and uncertainty", () => {
  const p = aggregate(fixture());
  assert.equal(p.state, "available");
  assert.equal(p.synthetic, true);
  assert.deepEqual(
    p.arms.map((a) => [
      a.households,
      a.readiness.count,
      a.readiness.rate,
      a.deliveryCost.amount,
    ]),
    [
      [20, 15, 75, 900],
      [20, 10, 50, 400],
    ],
  );
  assert.deepEqual(
    p.arms[0].helpReasons.map((c) => c.count),
    [15, 5, 0, 0],
  );
  assert.deepEqual(
    p.arms[1].helpReasons.map((c) => c.count),
    [10, 0, 5, 5],
  );
  assert.deepEqual(
    p.arms.map((a) => a.evidence.map((c) => c.count)),
    [
      [10, 5, 5],
      [5, 5, 10],
    ],
  );
  assert.equal(p.comparison.additionalReadyHouseholds, 5);
  assert.equal(p.comparison.incrementalDeliveryCost.amount, 500);
  assert.equal(p.comparison.costPerAdditionalReadyHousehold.amount, 100);
  assert.equal(p.comparison.readinessDifferencePercentagePoints, 25);
  assert(p.comparison.uncertainty95.lower < 0);
  assert(p.comparison.uncertainty95.upper > 25);
  assert.equal(p.decision.key, "bounded_test");
  assert.equal(p.decision.economicsAssumption.approved, false);
  assert.equal(p.decision.nextCohortMaximum, 100);
  assert(!JSON.stringify(p).includes("cohort_member_id"));
  assert(!JSON.stringify(p).includes("property_id"));
  assert(!JSON.stringify(p).includes("source_id"));
});
test("withdrawal eligibility cannot invert a small category via totals or cross-table equivalents", () => {
  const f = fixture();
  f.ids = f.ids.filter((id) => id !== 1);
  const p = aggregate(f);
  assert.equal(p.state, "suppressed");
  assert.deepEqual(p.arms, []);
  assert.equal(p.comparison, null);
  assert.equal(p.decision, null);
});
test("small arms, zero observations and duplicate/shared households fail safely", () => {
  const f = fixture();
  assert.equal(W.aggregate([], f.events, f.tasks, "2026-10").state, "no_data");
  const small = fixture();
  small.ids = small.ids.slice(0, 9).concat(small.ids.slice(20));
  assert.equal(aggregate(small).state, "suppressed");
  const dup = fixture();
  dup.events.push(structuredClone(dup.events[0]));
  assert.equal(aggregate(dup).state, "suppressed");
  const shared = fixture();
  shared.events[0].property_id = shared.events[1].property_id;
  shared.tasks[0].property_id = shared.tasks[1].property_id;
  assert.equal(aggregate(shared).state, "suppressed");
});
test("wrong sources, months, provenance, unresolved readiness and source mutation are excluded", () => {
  for (const edit of [
    (f) => (f.tasks[0].assigned_user_id = 999),
    (f) => (f.events[0].metadata.synthetic = false),
    (f) => mutate(f, 0, { assessedAt: "2026-11-01T00:00:00Z" }),
    (f) => mutate(f, 0, { unresolvedIssue: true }),
    (f) => (f.events[0].metadata.deliveryCostPence = 1),
  ]) {
    const f = fixture();
    edit(f);
    assert.equal(aggregate(f).state, "suppressed");
  }
});
test("neutral/adverse outcomes and expensive delivery never receive positive expansion advice", () => {
  const neutral = fixture();
  for (let i = 10; i < 15; i++)
    mutate(neutral, i, {
      evidence: "needs_help",
      helpReason: "cannot_locate",
      locatedStopTap: false,
      safeNextStep: false,
      unresolvedIssue: true,
    });
  const p = aggregate(neutral);
  assert.equal(p.decision.key, "revise_test");
  assert.equal(p.decision.nextCohortMaximum, null);
  assert.equal(p.comparison.costPerAdditionalReadyHousehold, null);
  assert(!p.decision.reason.includes("promising"));
  const costly = fixture();
  for (let i = 0; i < 20; i++) mutate(costly, i, { deliveryCostPence: 10000 });
  const c = aggregate(costly);
  assert.equal(c.decision.key, "do_not_expand");
  assert.equal(c.decision.nextCohortMaximum, null);
  assert(c.comparison.costPerAdditionalReadyHousehold.amount > 150);
});

test("adverse results and tiny complements never support expansion or disclosure", () => {
  const adverse = fixture();
  for (let i = 5; i < 15; i++)
    mutate(adverse, i, {
      evidence: "needs_help",
      helpReason: "cannot_locate",
      locatedStopTap: false,
      safeNextStep: false,
      unresolvedIssue: true,
    });
  const report = aggregate(adverse);
  assert.equal(report.comparison.additionalReadyHouseholds, -5);
  assert.equal(report.decision.key, "revise_test");
  assert.equal(report.decision.nextCohortMaximum, null);
  const nearAll = fixture();
  for (let i = 15; i < 19; i++)
    mutate(nearAll, i, {
      evidence: "evidenced",
      helpReason: "none",
      locatedStopTap: true,
      safeNextStep: true,
      unresolvedIssue: false,
    });
  assert.equal(aggregate(nearAll).state, "suppressed");
  assert.deepEqual(aggregate(nearAll).arms, []);
});
