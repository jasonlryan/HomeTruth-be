"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, "../../.investor-demo/partner-evidence.json"),
  ),
);
assert.equal(fixture.synthetic, true);
assert.equal(fixture.programmeKey, "ht331-synthetic-evidence-v1");
const port = process.env.DEMO_API_PORT || "8360";
assert(/^[0-9]+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535);
const origin = `http://127.0.0.1:${port}`;
const route = `/api/partner/programmes/${fixture.programmeId}/evidence`;
async function login(role) {
  return loginAccount(fixture.staff[role].email, fixture.password);
}
async function loginAccount(email, password) {
  const response = await fetch(origin + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password,
    }),
  });
  assert.equal(response.status, 200, "Synthetic account login");
  return (await response.json()).data.token;
}
async function main() {
  const analyst = await login("analyst");
  const auditor = await login("privacy_auditor");
  const get = (suffix, token) =>
    fetch(origin + route + suffix, {
      headers: token ? { authorization: token } : {},
    });
  assert.equal((await get(`?month=${fixture.month}`)).status, 401);
  assert.equal(
    (
      await fetch(
        origin +
          "/api/partner/programmes/2147483647/evidence?month=" +
          fixture.month,
        { headers: { authorization: analyst } },
      )
    ).status,
    403,
  );
  const response = await get(`?month=${fixture.month}`, analyst);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const report = (await response.json()).data;
  if (process.argv[2] === "--approval-required") {
    assert.equal(report.state, "approval_required");
    assert.deepEqual(report.partitions, []);
    assert.equal(
      (await get(`/export?month=${fixture.month}`, analyst)).status,
      403,
    );
    console.log(
      "Verified authenticated HTTP default-off report and blocked export.",
    );
    return;
  }
  assert.equal(report.state, "available");
  for (const role of ["sponsor", "programme_manager"]) {
    assert(
      fixture.staff[role],
      "Rerun seed for governed partner role identities",
    );
    const token = await login(role);
    const roleReport = await get(`?month=${fixture.month}`, token);
    assert.equal(roleReport.status, 200);
    assert.deepEqual(
      (await roleReport.json()).data.partitions,
      report.partitions,
    );
    const rolePack = await get(`/export?month=${fixture.month}`, token);
    assert.equal(rolePack.status, 200);
    assert.deepEqual((await rolePack.json()).partitions, report.partitions);
    assert.equal((await get("/definitions", token)).status, 200);
    const audit = await fetch(
      origin + `/api/partner/programmes/${fixture.programmeId}/audit-events`,
      { headers: { authorization: token } },
    );
    assert.equal(audit.status, role === "programme_manager" ? 200 : 403);
  }
  const local = require("dotenv").parse(
    fs.readFileSync(path.resolve(__dirname, "../../.investor-demo/local.env")),
  );
  const admin = await loginAccount(
    "admin.demo@example.invalid",
    local.ADMIN_PASSWORD,
  );
  const management =
    origin + `/api/admin/partner-programmes/programmes/${fixture.programmeId}`;
  assert.equal(
    (await fetch(management, { headers: { authorization: admin } })).status,
    200,
  );
  assert.equal(
    (await fetch(management, { headers: { authorization: analyst } })).status,
    403,
  );
  for (const suffix of [
    `?month=${fixture.month}`,
    "/definitions",
    `/export?month=${fixture.month}`,
  ])
    assert.equal((await get(suffix, admin)).status, 403);
  const measured = report.partitions.find(
    (p) => p.campaign.id === fixture.campaigns.measured,
  );
  assert.equal(measured.eligibleParticipants, 10);
  const metrics = Object.fromEntries(measured.metrics.map((m) => [m.key, m]));
  for (const key of [
    "propertySetup",
    "taskGeneration",
    "taskEngagement",
    "repeatUse",
  ]) {
    assert.equal(metrics[key].count, 5);
    assert.equal(metrics[key].rate, 50);
  }
  for (const key of ["documents", "propertyQuestions"]) {
    assert.equal(metrics[key].count, null);
    assert.equal(metrics[key].rate, null);
  }
  for (const [key, state] of [
    ["small", "suppressed"],
    ["empty", "no_data"],
  ]) {
    const p = report.partitions.find(
      (p) => p.campaign.id === fixture.campaigns[key],
    );
    assert.equal(p.state, state);
    assert.equal(p.eligibleParticipants, null);
    assert.deepEqual(p.metrics, []);
  }
  assert.equal((await get(`?month=${fixture.month}`, auditor)).status, 403);
  assert.equal((await get("/definitions", auditor)).status, 200);
  assert.equal(
    (await get(`/export?month=${fixture.month}`, auditor)).status,
    403,
  );
  const exported = await get(`/export?month=${fixture.month}`, analyst);
  assert.equal(exported.status, 200);
  assert.equal(exported.headers.get("cache-control"), "no-store");
  const pack = await exported.json();
  assert.deepEqual(pack.partitions, report.partitions);
  assert.equal(pack.definitions.version, "partner-evidence-v1");
  for (const field of [
    "user_id",
    "cohort_member_id",
    "property_id",
    "metadata",
    "password",
    "email",
  ])
    assert(!JSON.stringify(pack).includes(`"${field}"`), field);
  assert.equal(
    (await get(`?month=${fixture.month}&campaignId=2147483647`, analyst))
      .status,
    404,
  );
  for (const query of [
    `month=${new Date().toISOString().slice(0, 7)}`,
    "startDate=2026-10-01",
    "month=2026-13",
    `month=${fixture.month}&extra=1`,
  ])
    assert.equal((await get("?" + query, analyst)).status, 400);
  console.log(
    "Verified real HTTP login, 10/5=50% evidence, protected cells and partitions, HT admin management without implicit reporting, all governed role exports/audit boundaries, auditor restrictions, invalid filters and privacy-safe JSON export.",
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
