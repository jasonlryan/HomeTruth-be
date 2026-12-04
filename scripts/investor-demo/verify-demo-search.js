"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const { assertDemoTarget } = require("./target");
const { DEFAULT_PROJECT, projectDirectory } = require("./project-state");

async function main() {
  const project = process.env.COMPOSE_PROJECT_NAME || DEFAULT_PROJECT;
  const alternate = project !== DEFAULT_PROJECT;
  const state = projectDirectory(path.resolve(__dirname, "../.."), project);
  const settings = dotenv.parse(fs.readFileSync(path.join(state, "local.env")));
  assertDemoTarget({ ...settings, COMPOSE_PROJECT_NAME: project });
  const port = Number(process.env.DEMO_API_PORT || 8360);
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535 && (!alternate || port !== 8360), "Invalid demo API port");
  const base = "http://127.0.0.1:" + port;

  async function post(route, body, token) {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = token;
    const response = await fetch(base + route, {
      method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(30000)
    });
    assert.equal(response.status, 200, route + " returned " + response.status);
    return (await response.json()).data;
  }

  const maya = await post("/api/auth/login", { email: "maya.demo@example.invalid", password: settings.MAYA_PASSWORD });
  const admin = await post("/api/auth/login", { email: "admin.demo@example.invalid", password: settings.ADMIN_PASSWORD });
  const listing = await fetch(base + "/api/admin/investor-demo/knowledge", {
    headers: { authorization: admin.token }, redirect: "error", signal: AbortSignal.timeout(10000)
  });
  assert.equal(listing.status, 200, "Project knowledge snapshot unavailable");
  const snapshot = JSON.parse(fs.readFileSync(path.join(state, "knowledge.json")));
  assert.equal((await listing.json()).data.total, snapshot.length);
  const shared = await post("/api/documents/knowledge/search", {
    query: "What are the steps to buying a home in the UK?", limit: 5
  }, admin.token);
  assert.ok(shared.documents.some(doc => /buy|purchas/i.test(doc.title) && doc.chunks.some(chunk => chunk.text?.trim())), "Expected a cited buying guide");

  const route = "/api/user-documents/search";
  const query = "What defects or repairs did the surveyor identify in my building survey?";
  const privateResults = await post(route, { query, filters: { propertyId: 1001 } }, maya.token);
  const survey = privateResults.search_results.find(result => result.metadata.filename === "survey.pdf");
  assert.ok(survey?.text?.trim(), "Expected a passage from Maya’s survey");
  assert.equal(Number(survey.metadata.user_id), 1001);
  assert.equal(Number(survey.metadata.property_id), 1001);
  const other = await post(route, { query, filters: { documentId: survey.metadata.document_id } }, admin.token);
  assert.deepEqual(other.search_results, []);
  assert.deepEqual(other.documents, []);
  console.log("Verified shared buying guidance, Maya’s survey passage, and exclusion from another account.");
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
