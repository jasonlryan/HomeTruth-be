"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const mysql = require("mysql2/promise"),
  W = require("../../services/waterPilotContract");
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
const fixture = JSON.parse(
  fs.readFileSync(path.join(directory, "insurer-pack.json")),
);
assert(
  fixture.synthetic === true &&
    fixture.programmeKey === "kan25-insurer-preview-v1",
);
const origin = "http://127.0.0.1:8364";
async function request(route, token) {
  const response = await fetch(origin + route, {
    headers: token ? { authorization: token } : {},
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, json: await response.json() };
}
async function login(email) {
  const response = await fetch(origin + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: fixture.password }),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 200);
  return (await response.json()).data.token;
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
    const [[campaign]] = await db.execute(
      "SELECT id FROM partner_campaigns WHERE partner_programme_id=? AND campaign_key=?",
      [fixture.programmeId, W.CAMPAIGN_KEY],
    );
    assert(campaign);
    const [[sources]] = await db.execute(
      "SELECT COUNT(*) AS observations,COUNT(DISTINCT e.property_id) AS homes,COUNT(DISTINCT e.cohort_member_id) AS members,COUNT(DISTINCT e.source_id) AS tasks FROM pilot_events e JOIN property_tasks t ON t.id=e.source_id AND t.property_id=e.property_id AND t.assigned_user_id=e.user_id WHERE e.partner_campaign_id=? AND e.event_name=?",
      [campaign.id, W.EVENT],
    );
    assert.deepEqual(sources, {
      observations: 40,
      homes: 40,
      members: 40,
      tasks: 40,
    });
    const route = `/api/partner/programmes/${fixture.programmeId}/evidence`,
      query = `?month=2026-10&campaignId=${campaign.id}`;
    let exported;
    for (const email of [
      fixture.sponsorEmail || "sponsor.insurer.demo@example.invalid",
      fixture.analystEmail,
    ]) {
      const token = await login(email);
      for (const endpoint of [route + query, route + "/export" + query]) {
        const r = await request(endpoint, token);
        assert.equal(r.status, 200);
        const payload = r.json.data || r.json;
        assert.equal(payload.state, "available");
        assert.equal(payload.partitions.length, 1);
        const p = payload.partitions[0].waterPilot;
        assert.equal(p.state, "available");
        assert.deepEqual(
          p.arms.map((a) => [a.households, a.readiness.count]),
          [
            [20, 15],
            [20, 10],
          ],
        );
        assert.equal(p.comparison.costPerAdditionalReadyHousehold.amount, 100);
        assert.equal(p.decision.key, "bounded_test");
        assert.equal(p.decision.economicsAssumption.approved, false);
        for (const key of [
          "userId",
          "propertyId",
          "taskId",
          "cohort_member_id",
          "source_id",
        ])
          assert(!JSON.stringify(payload).includes('"' + key + '"'));
        exported = payload;
      }
      const all = await request(route + "?month=2026-10", token);
      const legacy = all.json.data.partitions.find(
        (p) => p.campaign.campaignKey === fixture.programmeKey,
      );
      for (const [key, count] of [
        ["propertySetup", 10],
        ["documents", 5],
        ["taskEngagement", 5],
        ["repeatUse", 5],
      ])
        assert.equal(legacy.metrics.find((m) => m.key === key).count, count);
      assert.equal(
        (await request(route + "?month=2099-10", token)).status,
        400,
      );
      assert.equal(
        (await request(route + "?month=2026-10&campaignId=999999", token))
          .status,
        404,
      );
    }
    for (const email of [fixture.auditorEmail, fixture.homeownerEmail]) {
      const token = await login(email);
      assert.equal((await request(route + query, token)).status, 403);
      assert.equal(
        (await request(route + "/export" + query, token)).status,
        403,
      );
    }
    fs.writeFileSync(
      path.join(directory, "water-pilot-evidence-2026-10.json"),
      JSON.stringify(exported, null, 2) + "\n",
      { mode: 0o600 },
    );
    console.log(
      JSON.stringify({
        synthetic: true,
        programmeId: fixture.programmeId,
        campaignId: campaign.id,
        sources,
        report: "PASS",
        export: "PASS",
        roleDenials: "PASS",
        legacyCampaign: "UNCHANGED",
        uncertainty95:
          exported.partitions[0].waterPilot.comparison.uncertainty95,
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
