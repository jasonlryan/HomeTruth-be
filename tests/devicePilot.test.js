const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { fixture, aggregate } = require("./fixtures/devicePilot");
const Journey = require("../services/deviceJourneyContract");
test("source-backed device counts, repair denominator and delivery costs hand-count correctly", () => {
  const p = aggregate(fixture());
  assert.equal(p.state, "available");
  assert.equal(p.eligibleHouseholds, 40);
  assert.deepEqual(
    p.metrics.map((m) => [m.key, m.count]),
    [
      ["installed", 40],
      ["suspectedAlert", 20],
      ["investigated", 20],
      ["confirmedLeak", 10],
      ["repaired", 10],
      ["noLeakFound", 5],
      ["closed", 15],
      ["unresolved", 5],
      ["noAlert", 20],
    ],
  );
  const repaired = p.metrics.find((m) => m.key === "repaired");
  assert.equal(repaired.denominator, 20);
  assert.equal(repaired.rate, 50);
  assert.equal(repaired.denominatorLabel, "alerted homes");
  assert.deepEqual(p.costs, {
    state: "measured",
    currency: "GBP",
    installation: 3000,
    support: 400,
    investigation: 600,
    repair: 1200,
    total: 5200,
  });
  assert.equal(p.decision.key, "follow_up_unresolved");
  assert.equal(p.decision.nextCohortMaximum, null);
  assert(p.decision.reason.includes("5 unresolved"));
  for (const forbidden of [
    "Robin",
    "Synthetic Device Pilot Lane",
    "Private source",
    "user_id",
    "property_id",
    "source_id",
    "evidenceId",
    "documentId",
    "event-",
  ])
    assert(!JSON.stringify(p).includes(forbidden));
});
test("small outcomes and complements suppress every derived metric, cost and decision", () => {
  const f = fixture();
  f.ids = f.ids.filter((id) => id !== 36);
  const p = aggregate(f);
  assert.equal(p.state, "suppressed");
  assert.deepEqual(p.metrics, []);
  assert.equal(p.costs, null);
  assert.equal(p.decision, null);
  assert.equal(p.eligibleHouseholds, null);
});
test("source loss, mismatch, chronology, duplicate homes and non-matching costs fail closed", () => {
  for (const mutate of [
    (f) => (f.documents[0].is_active = false),
    (f) => (f.documents[0].user_id = 99999),
    (f) =>
      (f.items[20].record.deviceJourney.events[2].occurredAt =
        "2026-10-01T00:00:00Z"),
    (f) => f.observations.push(structuredClone(f.observations[0])),
    (f) => (f.items[0].archived = true),
    (f) => (f.observations[0].metadata.supportCostPence = 0),
    (f) =>
      (f.documents[0].ai_analysis.deviceEvidence.costs.supportCostPence = 0),
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal(aggregate(f).state, "suppressed");
  }
  const empty = fixture();
  empty.ids = [];
  assert.equal(aggregate(empty).state, "no_data");
});
test("owner view exposes only readable confirmed sources and withholds derived resolution", () => {
  const f = fixture(),
    journey = f.items[20].record.deviceJourney;
  const evidence = journey.events.map((e) => ({
    id: e.evidenceId,
    documentId: e.evidenceId + 1000,
    name: e.title,
    matchStatus: "user_confirmed",
    hasText: true,
    status: "ready",
  }));
  assert.equal(Journey.ownerView(journey, evidence).status, "resolved");
  const missing = Journey.ownerView(journey, evidence.slice(1));
  assert.equal(missing.status, "source_unavailable");
  assert.deepEqual(missing.events[0].source, { state: "unavailable" });
  assert.equal(missing.events[0].occurredAt, null);
  assert(!JSON.stringify(missing.events[0]).includes("Private source"));
  assert(!JSON.stringify(missing.events[0]).includes("documentId"));
  for (const events of [[null], [{}, ...journey.events.slice(1)], "invalid"])
    assert.equal(Journey.ownerView({ ...journey, events }, evidence), null);
});
