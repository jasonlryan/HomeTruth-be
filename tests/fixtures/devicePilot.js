const D = require("../../services/devicePilotContract");
function fixture() {
  const ids = [],
    observations = [],
    items = [],
    links = [],
    documents = [];
  for (let i = 0; i < 40; i++) {
    const member = i + 1,
      user = i + 101,
      home = i + 201,
      item = i + 301,
      outcome =
        i < 20
          ? "no_alert"
          : i < 30
            ? "repaired"
            : i < 35
              ? "no_leak_found"
              : "unresolved";
    const m = {
      version: D.VERSION,
      synthetic: true,
      fixtureKey: D.CAMPAIGN_KEY,
      outcome,
      installationCostPence: 7500,
      supportCostPence: 1000,
      investigationCostPence: i < 20 ? 0 : 3000,
      repairCostPence: outcome === "repaired" ? 12000 : 0,
    };
    const types =
      outcome === "no_alert"
        ? ["installation"]
        : outcome === "unresolved"
          ? ["installation", "suspected_leak_alert", "investigation"]
          : outcome === "no_leak_found"
            ? [
                "installation",
                "suspected_leak_alert",
                "investigation",
                "closure",
              ]
            : [
                "installation",
                "suspected_leak_alert",
                "investigation",
                "repair",
                "closure",
              ];
    const events = types.map((type, j) => {
      const id = `event-${i}-${j}`,
        evidenceId = 1000 + i * 10 + j,
        documentId = 2000 + i * 10 + j,
        occurredAt = `2026-11-${String(j + 2).padStart(2, "0")}T12:00:00.000Z`;
      const costs = {
        installationCostPence: type === "installation" ? 7500 : 0,
        supportCostPence: type === "installation" ? 1000 : 0,
        investigationCostPence: type === "investigation" ? 3000 : 0,
        repairCostPence: type === "repair" ? 12000 : 0,
      };
      links.push({
        id: evidenceId,
        item_id: item,
        user_document_id: documentId,
        match_status: "user_confirmed",
      });
      documents.push({
        id: documentId,
        user_id: user,
        is_active: true,
        status: "ready",
        ai_analysis: {
          deviceEvidence: {
            synthetic: true,
            eventId: id,
            type,
            occurredAt,
            costs: structuredClone(costs),
          },
        },
      });
      return {
        id,
        type,
        occurredAt,
        title: "Private source title " + id,
        summary: "Private source summary " + id,
        evidenceId,
        costs,
      };
    });
    items.push({
      id: item,
      property_id: home,
      created_by_user_id: user,
      archived: false,
      record: {
        deviceJourney: {
          version: "device-journey-v1",
          synthetic: true,
          deviceKind: "water_leak_detector",
          outcome,
          events,
        },
        devicePilotObservation: structuredClone(m),
      },
    });
    observations.push({
      cohort_member_id: member,
      user_id: user,
      property_id: home,
      source_model: "HomeItem",
      source_id: item,
      metadata: m,
      occurred_at: "2026-11-30T12:00:00Z",
    });
    ids.push(member);
  }
  return { ids, observations, items, links, documents };
}
function aggregate(f) {
  return D.aggregate(
    f.ids,
    f.observations,
    f.items,
    f.links,
    f.documents,
    "2026-11",
  );
}
module.exports = { fixture, aggregate };
