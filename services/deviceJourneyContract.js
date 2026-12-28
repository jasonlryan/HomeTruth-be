"use strict";
const VERSION = "device-journey-v1";
const TYPES = [
  "installation",
  "suspected_leak_alert",
  "investigation",
  "repair",
  "closure",
];
function valid(journey) {
  if (
    journey?.version !== VERSION ||
    journey.synthetic !== true ||
    journey.deviceKind !== "water_leak_detector" ||
    !["no_alert", "repaired", "no_leak_found", "unresolved"].includes(
      journey.outcome,
    ) ||
    !Array.isArray(journey.events)
  )
    return false;
  const expected =
    journey.outcome === "no_alert"
      ? ["installation"]
      : journey.outcome === "unresolved"
        ? TYPES.slice(0, 3)
        : journey.outcome === "no_leak_found"
          ? TYPES.filter((t) => t !== "repair")
          : TYPES;
  if (journey.events.length !== expected.length) return false;
  let previous = -Infinity;
  const ids = new Set();
  for (let index = 0; index < expected.length; index++) {
    const event = journey.events[index];
    if (!event || typeof event !== "object") return false;
    const timestamp = new Date(event.occurredAt).getTime();
    if (
      event.type !== expected[index] ||
      typeof event.occurredAt !== "string" ||
      !Number.isFinite(timestamp) ||
      timestamp <= previous ||
      typeof event.id !== "string" ||
      !event.id.trim() ||
      ids.has(event.id) ||
      !Number.isSafeInteger(event.evidenceId) ||
      event.evidenceId <= 0 ||
      typeof event.title !== "string" ||
      !event.title.trim() ||
      typeof event.summary !== "string" ||
      !event.summary.trim()
    )
      return false;
    previous = timestamp;
    ids.add(event.id);
  }
  return true;
}
function ownerView(journey, evidence) {
  if (!valid(journey)) return null;
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const allSources = journey.events.every((event) => {
    const source = byId.get(event.evidenceId);
    return (
      source?.matchStatus === "user_confirmed" &&
      source.hasText &&
      source.status === "ready"
    );
  });
  return {
    version: VERSION,
    synthetic: true,
    deviceKind: journey.deviceKind,
    deviceLabel: "LeakBot · synthetic demonstration",
    status: !allSources
      ? "source_unavailable"
      : journey.outcome === "no_alert"
        ? "monitoring"
        : journey.outcome === "unresolved"
          ? "requires_attention"
          : "resolved",
    boundary:
      "Synthetic installation, alert and plumber records. No hardware or vendor connection. A suspected continuous-flow alert does not pinpoint a leak or automatically close a valve.",
    // A complete sequence can reveal the outcome even if its status is masked.
    // Withhold the sequence as a unit when any source is inaccessible.
    events: !allSources
      ? []
      : journey.events.map((event) => {
          const source = byId.get(event.evidenceId),
            readable =
              source?.matchStatus === "user_confirmed" &&
              source.hasText &&
              source.status === "ready";
          return readable
            ? {
                id: event.id,
                type: event.type,
                occurredAt: event.occurredAt,
                title: event.title,
                summary: event.summary,
                source: {
                  state: "available",
                  documentId: source.documentId,
                  evidenceId: source.id,
                  label: source.name,
                },
              }
            : {
                id: event.id,
                type: event.type,
                occurredAt: null,
                title: "Source unavailable",
                summary:
                  "This event is withheld until its source can be read under your current access.",
                source: { state: "unavailable" },
              };
        }),
  };
}
function withoutDeviceProof(record) {
  const { deviceJourney, devicePilotObservation, ...publicRecord } = record;
  return publicRecord;
}
module.exports = { VERSION, TYPES, valid, ownerView, withoutDeviceProof };
