"use strict";
// Synthetic claims deliberately do not create PropertyPerson authority. The only
// granted read is access(), an allowlisted claim receipt; existing home APIs deny it.
const crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const db = require("../config/database");
const Claim = require("../models/demoPropertyClaim");
const User = require("../models/User");
const Property = require("../models/property");
const Address = require("../models/propertyAddress");
const Person = require("../models/propertyPerson");
const Fact = require("../models/propertyFact");
const fixture =
  require("../scripts/investor-demo/fixtures/brighton-addresses.json").find(
    (r) => r.id === 456,
  );
const selection = "demo-brighton:456";
const source = "brighton-demo:456";
const scope = "synthetic_claim_receipt";
const proofExpiresAt = new Date("2027-12-31T23:59:59Z");
async function availableProof(user, propertyId, transaction) {
  const users = await User.findAll({
    where: {
      email: "maya.demo@example.invalid",
    },
    transaction,
  });
  const homes = await Property.findAll({
    where: {
      source_ref: "maya-demo:home",
      source_type: "import",
      created_by_user_id: user.id,
    },
    transaction,
  });
  if (
    users.length !== 1 ||
    users[0].id !== user.id ||
    !user.is_verified ||
    homes.length !== 1 ||
    proofExpiresAt <= new Date()
  )
    return null;
  return proof(user.id, propertyId);
}
function proof(applicantId, propertyId) {
  return {
    valid_from: "2026-01-01",
    valid_to: "2027-12-31",
    reference: "maya-synthetic-tenancy:brighton-demo:456:v1",
    applicant_id: applicantId,
    property_id: propertyId,
    relationship_type: "tenant",
    source_ref: source,
    provenance: "server_generated_synthetic_tenancy_v1",
    restricted: true,
    synthetic: true,
  };
}
function fail(status, message) {
  throw Object.assign(new Error(message), {
    status,
    statusCode: status,
  });
}
function fields(body, allowed) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((k) => !allowed.includes(k))
  )
    fail(400, "Invalid claim payload");
}
function gate() {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.APP_ENV === "production"
  )
    fail(404, "Not found");
  try {
    require("../scripts/investor-demo/target").assertDemoTarget(process.env);
  } catch {
    fail(404, "Not found");
  }
}
async function actor(id, transaction) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0)
    fail(401, "Authentication required");
  const user = await User.findByPk(id, {
    transaction,
  });
  if (!user || !user.is_verified) fail(403, "Verified account required");
  return user;
}
async function reviewer(id, transaction) {
  const user = await actor(id, transaction);
  const rows = await User.findAll({
    where: {
      email: "admin.demo@example.invalid",
    },
    transaction,
  });
  if (rows.length !== 1 || rows[0].id !== user.id || user.role !== "admin")
    fail(403, "Designated demo reviewer required");
  return user;
}
async function dwelling(transaction) {
  const rows = await Property.findAll({
    where: {
      source_type: "import",
      source_ref: source,
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (rows.length !== 1) fail(409, "Trusted demo dwelling unavailable");
  const p = rows[0];
  if (p.property_type !== "flat" || p.lifecycle_status !== "active")
    fail(409, "Trusted demo dwelling unavailable");
  const addresses = await Address.findAll({
    where: {
      property_id: p.id,
      is_current: true,
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const split = fixture.address.lastIndexOf(",");
  if (
    addresses.length !== 1 ||
    addresses[0].address_line_1 !== fixture.address.slice(0, split).trim() ||
    addresses[0].town_city !== fixture.address.slice(split + 1).trim() ||
    addresses[0].postcode !== fixture.postcode ||
    addresses[0].country !== "GB" ||
    addresses[0].address_line_2
  )
    fail(409, "Trusted demo dwelling unavailable");
  const facts = await Fact.findAll({
    where: {
      property_id: p.id,
      fact_namespace: "investor_demo",
      fact_type: "portfolio_record",
      is_current: true,
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (
    facts.length !== 1 ||
    facts[0].value_json?.dataset_id !== "brighton-demo" ||
    facts[0].value_json?.demo_only !== true ||
    facts[0].value_json?.source_id !== 456
  )
    fail(409, "Trusted demo provenance unavailable");
  return p;
}
async function locked(id, transaction) {
  // Consistent dwelling-first order serializes competing claims as well as retries.
  const p = await dwelling(transaction);
  const claim = await Claim.findByPk(id, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (
    !claim ||
    claim.property_id !== p.id ||
    claim.address_selection_id !== selection ||
    !["tenant", "owner"].includes(claim.relationship_type)
  )
    fail(404, "Claim not found");
  return claim;
}
function receipt(c) {
  const evidenceStatus = !c.evidence ? "missing" :
    new Date(c.evidence_expires_at) > new Date() ? "submitted" : "expired";
  return {
    id: c.id,
    address_selection_id: c.address_selection_id,
    address: fixture.address,
    postcode: fixture.postcode,
    relationship_type: c.relationship_type,
    status: c.status,
    missing_evidence: evidenceStatus === "submitted"
      ? null
      : `Current verified ${c.relationship_type} proof for this dwelling is required`,
    evidence_status: evidenceStatus,
    review_reason: c.review_reason,
    review_history: (c.review_history || []).map((event) => ({
      decision: event.decision,
      reason: event.reason,
      reviewed_at: event.reviewed_at,
    })),
    evidence: c.evidence
      ? {
          synthetic: true,
          restricted: true,
          relationship_type: "tenant",
          provenance: c.evidence.provenance,
          expires_at: c.evidence_expires_at,
          reference: c.evidence.reference,
        }
      : null,
  };
}
async function authorize(id, claim, transaction) {
  const user = await actor(id, transaction);
  if (user.id !== claim.applicant_id) {
    try {
      await reviewer(id, transaction);
    } catch (error) {
      if (error.status !== 403) throw error;
      fail(404, "Claim not found");
    }
  }
  return user;
}
function validEvidence(c) {
  const e = c.evidence;
  return (
    e &&
    e.applicant_id === c.applicant_id &&
    e.property_id === c.property_id &&
    e.relationship_type === "tenant" &&
    e.source_ref === source &&
    e.reference === "maya-synthetic-tenancy:brighton-demo:456:v1" &&
    e.valid_from === "2026-01-01" &&
    e.valid_to === "2027-12-31" &&
    new Date() >= new Date("2026-01-01T00:00:00Z") &&
    e.provenance === "server_generated_synthetic_tenancy_v1" &&
    e.restricted === true &&
    new Date(c.evidence_expires_at) > new Date()
  );
}
async function noRevokedRelationship(c, transaction) {
  const rows = await Person.findAll({
    where: {
      property_id: c.property_id,
      user_id: c.applicant_id,
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (
    rows.some(
      (r) =>
        ["ended", "revoked", "disputed"].includes(r.relationship_status) ||
        (r.end_date && r.end_date <= new Date().toISOString().slice(0, 10)),
    )
  )
    fail(409, "Prior relationship requires separate review");
}
async function create(id, body) {
  gate();
  fields(body, ["address_selection_id", "relationship_type"]);
  if (
    body.address_selection_id !== selection ||
    !["tenant", "owner"].includes(body.relationship_type)
  )
    fail(
      422,
      "Only the configured synthetic dwelling and supported roles are available",
    );
  return db.transaction(async (transaction) => {
    const u = await actor(id, transaction);
    if (u.role === "admin") fail(403, "Reviewer cannot apply");
    const p = await dwelling(transaction);
    let c = await Claim.findOne({
      where: {
        applicant_id: u.id,
        property_id: p.id,
        relationship_type: body.relationship_type,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!c) {
      const evidence =
        body.relationship_type === "tenant"
          ? await availableProof(u, p.id, transaction)
          : null;
      c = await Claim.create(
        {
          id: crypto.randomUUID(),
          applicant_id: u.id,
          property_id: p.id,
          address_selection_id: selection,
          relationship_type: body.relationship_type,
          evidence,
          evidence_expires_at: evidence ? proofExpiresAt : null,
        },
        {
          transaction,
        },
      );
    }
    return receipt(c);
  });
}
async function status(id, claimId) {
  gate();
  return db.transaction(async (transaction) => {
    const c = await locked(claimId, transaction);
    await authorize(id, c, transaction);
    return receipt(c);
  });
}
async function addEvidence(id, claimId, body) {
  gate();
  fields(body, []);
  return db.transaction(async (transaction) => {
    const c = await locked(claimId, transaction);
    const u = await actor(id, transaction);
    if (u.id !== c.applicant_id) fail(404, "Claim not found");
    if (!["pending", "needs_more_evidence"].includes(c.status))
      fail(409, "Claim is already decided");
    const evidence =
      c.relationship_type === "tenant"
        ? await availableProof(u, c.property_id, transaction)
        : null;
    if (!evidence)
      fail(422, "No independently seeded role evidence is available");
    if (c.evidence && isDeepStrictEqual(c.evidence, evidence))
      return receipt(c);
    c.evidence = evidence;
    c.evidence_expires_at = proofExpiresAt;
    c.status = "pending";
    await c.save({
      transaction,
    });
    return receipt(c);
  });
}
async function review(id, claimId, body) {
  gate();
  fields(body, ["decision", "reason"]);
  if (
    typeof body.reason !== "string" ||
    !body.reason.trim() ||
    body.reason.length > 500
  )
    fail(400, "A meaningful review reason is required");
  body = { ...body, reason: body.reason.trim() };
  if (!["approved", "rejected", "needs_more_evidence"].includes(body.decision))
    fail(400, "Invalid review decision");
  return db.transaction(async (transaction) => {
    await reviewer(id, transaction);
    const c = await locked(claimId, transaction);
    if (Number(id) === c.applicant_id) fail(403, "Self review forbidden");
    if (
      c.status === body.decision &&
      c.review_reason === body.reason &&
      (c.status !== "approved" ||
        (c.grant_status === "active" && validEvidence(c)))
    )
      return receipt(c);
    if (["approved", "rejected", "revoked", "ended"].includes(c.status)) {
      fail(409, "Claim is already decided");
    }
    if (body.decision === "approved") {
      if (c.relationship_type !== "tenant" || !validEvidence(c))
        fail(422, "Current restricted synthetic tenancy evidence required");
      const applicant = await actor(c.applicant_id, transaction);
      if (!(await availableProof(applicant, c.property_id, transaction)))
        fail(422, "Trusted applicant evidence unavailable");
      await noRevokedRelationship(c, transaction);
      c.grant_status = "active";
      c.granted_at = new Date();
    }
    c.review_history = [
      ...(c.review_history || []),
      {
        decision: body.decision,
        reviewer_id: Number(id),
        reason: body.reason || null,
        reviewed_at: new Date().toISOString(),
        evidence: c.evidence,
        evidence_expires_at: c.evidence_expires_at,
        reference: c.evidence?.reference || null,
      },
    ];
    c.status = body.decision;
    c.reviewer_id = Number(id);
    c.review_reason = body.reason || null;
    c.reviewed_at = new Date();
    await c.save({
      transaction,
    });
    return receipt(c);
  });
}
async function reviewQueue(id) {
  gate();
  return db.transaction(async (transaction) => {
    await reviewer(id, transaction);
    const rows = await Claim.findAll({
      order: [["created_at", "ASC"]],
      where: { status: ["pending", "needs_more_evidence"] },
      transaction,
    });
    const applicants = await User.findAll({
      where: { id: [...new Set(rows.map((row) => row.applicant_id))] },
      attributes: ["id", "first_name", "last_name", "email"],
      transaction,
    });
    const byId = new Map(applicants.map((user) => [user.id, user]));
    const claims = [];
    for (const row of rows) {
      const applicant = byId.get(row.applicant_id);
      claims.push({
        ...receipt(row),
        applicant: {
          id: row.applicant_id,
          name: [applicant?.first_name, applicant?.last_name]
            .filter(Boolean)
            .join(" "),
          email: applicant?.email,
        },
        evidence: row.evidence,
        evidence_expires_at: row.evidence_expires_at,
      });
    }
    return {
      claims,
    };
  });
}
async function access(id, claimId) {
  gate();
  return db.transaction(async (transaction) => {
    const c = await locked(claimId, transaction);
    const u = await actor(id, transaction);
    if (u.id !== c.applicant_id) fail(404, "Claim not found");
    if (
      c.status !== "approved" ||
      c.grant_status !== "active" ||
      !validEvidence(c)
    )
      fail(403, "Approved current claim access required");
    if (!(await availableProof(u, c.property_id, transaction)))
      fail(403, "Trusted applicant evidence unavailable");
    await noRevokedRelationship(c, transaction);
    return {
      claim_id: c.id,
      scope,
      address: fixture.address,
      postcode: fixture.postcode,
      relationship_type: "tenant",
      synthetic: true,
      property: {
        property_type: "flat",
        dataset: "brighton-demo",
        source_ref: source,
      },
      tenancy: {
        reference: c.evidence.reference,
        valid_from: c.evidence.valid_from,
        valid_to: c.evidence.valid_to,
      },
    };
  });
}
module.exports = {
  create,
  status,
  addEvidence,
  review,
  reviewQueue,
  access,
};
