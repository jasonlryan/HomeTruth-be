"use strict";
// Opt-in mutation of this fixture's homeowner only; reporting remains ordinary monthly evidence.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, "../../.investor-demo/insurer-pack.json"),
  ),
);
assert(
  fixture.synthetic === true &&
    fixture.programmeKey === "kan25-insurer-preview-v1",
);
const origin = "http://127.0.0.1:8364";
async function request(route, token, method = "GET", body) {
  const response = await fetch(origin + route, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: token } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json();
  return { status: response.status, json };
}
async function login(email) {
  const r = await request("/api/auth/login", null, "POST", {
    email,
    password: fixture.password,
  });
  assert.equal(r.status, 200);
  return r.json.data.token;
}
async function main() {
  const invite = await request(
    "/api/partner-onboarding/invites/" + fixture.inviteCode,
  );
  assert.equal(invite.status, 200);
  assert.equal(
    invite.json.data.acquisition.contentPack.key,
    "insurer-home-care",
  );
  const owner = await login(fixture.homeownerEmail),
    analyst = await login(fixture.analystEmail),
    auditor = await login(fixture.auditorEmail);
  const route = `/api/partner/programmes/${fixture.programmeId}/evidence`;
  assert.equal((await request(route + "?month=2026-10", owner)).status, 403);
  assert.equal(
    (
      await request(
        `/api/property-records/${fixture.propertyId}/tasks`,
        analyst,
      )
    ).status,
    404,
  );
  assert(
    [200, 201].includes(
      (
        await request("/api/partner-onboarding/claim", owner, "POST", {
          inviteCode: fixture.inviteCode,
        })
      ).status,
    ),
  );
  const scopes = [
    "hometruth_processing",
    "aggregate_analytics",
    "partner_reporting",
    "partner_contact_servicing",
  ];
  const consent = await request(
    "/api/partner-onboarding/consents",
    owner,
    "POST",
    {
      inviteCode: fixture.inviteCode,
      consents: scopes.map((scope) => ({
        scope,
        granted: scope !== "partner_contact_servicing",
      })),
    },
  );
  assert.equal(consent.status, 201);
  const attached = await request(
    "/api/partner-onboarding/property",
    owner,
    "POST",
    { inviteCode: fixture.inviteCode, propertyId: fixture.propertyId },
  );
  assert.equal(attached.status, 200);
  const tasks = await request(
    `/api/property-records/${fixture.propertyId}/tasks`,
    owner,
  );
  assert.equal(tasks.status, 200);
  const list = Array.isArray(tasks.json.data)
    ? tasks.json.data
    : tasks.json.data.tasks;
  const task = list.find((t) => t.taskType === "service_due");
  assert(task, "Existing fact-backed service review task");
  const action = await request(
    `/api/property-records/${fixture.propertyId}/tasks/${task.id}`,
    owner,
    "PATCH",
    { status: task.status === "dismissed" ? "open" : "dismissed" },
  );
  assert.equal(action.status, 200);
  const evidence = await request(route + "?month=2026-10", analyst);
  assert.equal(evidence.status, 200);
  assert.equal(evidence.json.data.state, "available");
  const partition = evidence.json.data.partitions[0];
  assert.equal(partition.eligibleParticipants, 10);
  const metric = partition.metrics.find((m) => m.key === "taskEngagement");
  assert.equal(metric.count, 5);
  const exported = await request(route + "/export?month=2026-10", analyst);
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.json.partitions, evidence.json.data.partitions);
  const text = JSON.stringify(exported.json);
  for (const secret of [
    fixture.homeownerEmail,
    "Synthetic Harbour Lane",
    "Synthetic boiler service",
    fixture.password,
  ])
    assert(!text.includes(secret));
  assert.equal((await request(route + "?month=2026-10", auditor)).status, 403);
  assert.equal((await request(route + "/definitions", auditor)).status, 200);
  console.log(
    "PASS insurer shared onboarding → consent → owned property → source-backed task action; scoped aggregate/export and denied individual partner access. October fixture 5/10 task engagement; live December action outside completed-month report.",
  );
}
main().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
