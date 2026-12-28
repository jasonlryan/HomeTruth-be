"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict"),
  mysql = require("mysql2/promise");
const directory = path.resolve(
  __dirname,
  "../../.investor-demo/projects/hometruth-investor-demo-kan25-20261210",
);
const env = require("dotenv").parse(
  fs.readFileSync(path.join(directory, "local.env")),
);
require("./target").assertDemoTarget(env);
assert.equal(
  env.COMPOSE_PROJECT_NAME,
  "hometruth-investor-demo-kan25-20261210",
);
assert.equal(env.DB_PORT, "3375");
const f = JSON.parse(
    fs.readFileSync(path.join(directory, "insurer-pack.json")),
  ),
  state = JSON.parse(
    fs.readFileSync(path.join(directory, "device-pilot-public.json")),
  );
assert(
  f.synthetic === true &&
    state.synthetic === true &&
    state.campaignKey === "kan60-leakbot-device-v1",
);
const origin = "http://127.0.0.1:8364";
async function get(route, token) {
  const r = await fetch(origin + route, {
    headers: token ? { authorization: token } : {},
    signal: AbortSignal.timeout(15000),
  });
  const json = await r.json();
  return { status: r.status, data: json.data || json, json };
}
async function login(email) {
  const r = await fetch(origin + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: f.password }),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(r.status, 200);
  return (await r.json()).data.token;
}
async function verify() {
  const db = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
  });
  try {
    const [[sources]] = await db.execute(
      "SELECT COUNT(*) AS observations,COUNT(DISTINCT source_id) AS items,COUNT(DISTINCT property_id) AS homes FROM pilot_events WHERE partner_programme_id=? AND partner_campaign_id=? AND event_name=?",
      [state.programmeId, state.campaignId, "device_pilot_observation"],
    );
    assert.deepEqual(sources, { observations: 40, items: 40, homes: 40 });
    const route = `/api/partner/programmes/${state.programmeId}/evidence`,
      query = `?month=2026-11&campaignId=${state.campaignId}`;
    let evidence;
    for (const email of [
      f.sponsorEmail || "sponsor.insurer.demo@example.invalid",
      f.analystEmail,
    ]) {
      const token = await login(email),
        list = await get("/api/partner/programmes", token);
      assert.equal(list.status, 200);
      const entry = list.data.find((p) => p.programme.id === state.programmeId);
      assert.deepEqual(entry.programme.reportingDefaults, {
        month: "2026-11",
        campaignKey: state.campaignKey,
      });
      for (const endpoint of [route + query, route + "/export" + query]) {
        const r = await get(endpoint, token);
        assert.equal(r.status, 200);
        const p = r.data.partitions[0].devicePilot;
        assert.equal(p.state, "available");
        assert.equal(p.observationMonth, "2026-11");
        assert.equal(p.ownerIllustrationMonth, "2026-12");
        assert.equal(p.eligibleHouseholds, 40);
        assert.deepEqual(
          p.metrics.map((m) => m.count),
          [40, 20, 20, 10, 10, 5, 15, 5, 20],
        );
        assert.equal(
          p.metrics.find((m) => m.key === "repaired").denominator,
          20,
        );
        assert.equal(p.costs.total, 5200);
        assert.equal(p.decision.key, "follow_up_unresolved");
        assert.equal(p.decision.nextCohortMaximum, null);
        for (const key of [
          "user_id",
          "property_id",
          "source_id",
          "documentId",
          "evidenceId",
          "itemId",
          "deviceJourney",
        ])
          assert(!JSON.stringify(r.data).includes('"' + key + '"'));
        assert(!JSON.stringify(r.data).includes("Robin"));
        evidence = r.data;
      }
      assert.equal(
        (
          await get(
            `/api/property-records/${state.robin.propertyId}/items/${state.robin.itemId}`,
            token,
          )
        ).status,
        404,
      );
    }
    for (const email of [f.auditorEmail, f.homeownerEmail]) {
      const token = await login(email);
      assert.equal((await get(route + query, token)).status, 403);
      assert.equal((await get(route + "/export" + query, token)).status, 403);
    }
    const owner = await login(f.homeownerEmail),
      item = await get(
        `/api/property-records/${state.robin.propertyId}/items/${state.robin.itemId}`,
        owner,
      );
    assert.equal(item.status, 200);
    assert(!("deviceJourney" in item.data.record));
    assert(!("devicePilotObservation" in item.data.record));
    const j = item.data.deviceJourney;
    assert.equal(j.status, "resolved");
    assert.equal(j.events.length, 5);
    assert.deepEqual(
      j.events.map((e) => e.occurredAt.slice(0, 10)),
      ["2026-12-15", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"],
    );
    for (const e of j.events) {
      assert.equal(e.source.state, "available");
      const preview = await get(
        `/api/user-documents/${e.source.documentId}/preview`,
        owner,
      );
      assert.equal(preview.status, 200);
      assert(JSON.stringify(preview.data).includes("SYNTHETIC"));
    }
    fs.writeFileSync(
      path.join(directory, "device-pilot-evidence-2026-11.json"),
      JSON.stringify(evidence, null, 2) + "\n",
      { mode: 0o600 },
    );
    fs.writeFileSync(
      path.join(directory, "device-owner-journey.json"),
      JSON.stringify(j, null, 2) + "\n",
      { mode: 0o600 },
    );
    console.log(
      JSON.stringify({
        synthetic: true,
        campaignId: state.campaignId,
        robin: state.robin,
        sources,
        report: "PASS",
        export: "PASS",
        ownerSources: "PASS",
        roleDenials: "PASS",
        reportingDefaults: "PASS",
      }),
    );
  } finally {
    await db.end();
  }
}
verify().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
