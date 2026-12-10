const W = require("../../services/waterPilotContract");
function fixture() {
  const ids = [],
    events = [],
    tasks = [];
  for (let i = 0; i < 40; i++) {
    const arm = i < 20 ? "guided" : "usual",
      j = i % 20,
      ready = j < (arm === "guided" ? 15 : 10);
    const m = {
      version: W.VERSION,
      synthetic: true,
      arm,
      evidence: !ready
        ? "needs_help"
        : j < 5
          ? "homeowner_reported"
          : "evidenced",
      helpReason: ready
        ? "none"
        : arm === "guided"
          ? "cannot_locate"
          : j < 15
            ? "cannot_operate"
            : "needs_professional",
      locatedStopTap: ready || arm === "usual",
      safeNextStep: ready,
      unresolvedIssue: !ready,
      assessedAt: "2026-10-20T12:00:00.000Z",
      deliveryCostPence: arm === "guided" ? 4500 : 2000,
    };
    ids.push(i + 1);
    events.push({
      cohort_member_id: i + 1,
      user_id: i + 101,
      property_id: i + 201,
      occurred_at: "2026-10-20T12:00:00.000Z",
      source_model: "PropertyTask",
      source_id: i + 301,
      metadata: m,
    });
    tasks.push({
      id: i + 301,
      property_id: i + 201,
      assigned_user_id: i + 101,
      generation_key: W.CAMPAIGN_KEY + ":" + i,
      metadata: { waterPilotObservation: structuredClone(m) },
    });
  }
  return { ids, events, tasks };
}
module.exports = { fixture };
