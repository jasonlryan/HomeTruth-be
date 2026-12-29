"use strict";
const crypto = require("node:crypto");
const { Op } = require("sequelize");
const db = require("../config/database");
const {
  PropertyPerson,
  PropertyFact,
  EvidenceSource,
  PropertyDocument,
  UserDocument,
  User,
  PropertyAddress,
} = require("../models");
const {
  Field,
  Authority,
  Approval,
  Offer,
  OfferField,
  Plan,
  Operation,
} = require("../models/homeHandover");
const current = require("./propertyReadPermission");
const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode });
};
const id = (v) => {
  if (!Number.isSafeInteger(Number(v)) || Number(v) <= 0)
    fail("Invalid identifier");
  return Number(v);
};
const version = (r) => String(r.access_revision); // Locked model transitions advance on every authority change.
const hash = (v) =>
  crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex");
const owner = (r) =>
  current(r) &&
  ["owner", "seller"].includes(r.relationship_type) &&
  ["manage", "admin", "contribute"].includes(r.permission_level);
const mixedPrivateFields = (value) =>
  typeof value === "string" &&
  /(?:£|\bGBP\s*\d|\b\d[\d,.]*\s*(?:pounds|GBP)\b|\b(?:paid|spent|budget|private invoice|private receipt)\b)/i.test(
    value,
  );
const plain = (r) => (r?.get ? r.get({ plain: true }) : r);
async function relation(userId, propertyId, t, manage = false) {
  const r = await PropertyPerson.findOne({
    where: {
      user_id: id(userId),
      property_id: id(propertyId),
      relationship_status: "active",
    },
    transaction: t,
    lock: t?.LOCK.UPDATE,
  });
  if (!current(r)) fail("Home record not found", 404);
  if (manage && !owner(r)) fail("Current owner authority required", 403);
  return r;
}
async function atomic(userId, propertyId, operation, payload, work) {
  const key = payload.idempotencyKey;
  if (typeof key !== "string" || !key.trim() || key.length > 128)
    fail("idempotencyKey is required");
  const fingerprint = hash({ ...payload, idempotencyKey: undefined });
  return db.transaction(async (t) => {
    // Serialise actor/home mutations before checking uniqueness and current authority.
    await User.findByPk(id(userId), { transaction: t, lock: t.LOCK.UPDATE });
    if (!["withdraw", "retract"].includes(operation))
      await relation(userId, propertyId, t);
    const where = {
      user_id: id(userId),
      property_id: id(propertyId),
      operation,
      request_key: key,
    };
    const old = await Operation.findOne({ where, transaction: t });
    if (old) {
      if (old.fingerprint !== fingerprint)
        fail("Idempotency key has different input", 409);
      return old.result_json;
    }
    const result = await work(t);
    await Operation.create(
      { ...where, fingerprint, result_json: result },
      { transaction: t },
    );
    return result;
  });
}
async function documentFor(field, t) {
  if (!field.evidence_source_id) return null;
  const e = await EvidenceSource.findOne({
    where: { id: field.evidence_source_id, property_id: field.property_id },
    transaction: t,
  });
  if (!e?.property_document_id) return null;
  const link = await PropertyDocument.findOne({
    where: {
      id: e.property_document_id,
      property_id: field.property_id,
      is_active: true,
    },
    transaction: t,
  });
  if (
    !link ||
    (e.user_document_id && e.user_document_id !== link.user_document_id)
  )
    return null;
  const doc = await UserDocument.findOne({
    where: {
      id: link.user_document_id,
      user_id: field.author_user_id,
      is_active: true,
    },
    transaction: t,
  });
  if (
    !doc ||
    hash([doc.id, doc.updatedAt || doc.updated_at, doc.file_path]) !==
      field.source_revision
  )
    return null;
  return doc;
}
async function render(field, t, knownActors = null) {
  const actors =
    knownActors ||
    (await User.findAll({
      where: { id: field.attribution_user_ids },
      attributes: ["id", "first_name", "last_name"],
      transaction: t,
    }));
  const result = {
    id: field.id,
    fieldRevisionId: field.id,
    propertyFactId: field.property_fact_id,
    statementId: field.statement_key,
    revision: field.revision,
    kind: field.kind,
    value: field.value_json,
    attributions: field.attribution_user_ids.map((userId) => ({
      userId,
      label:
        actors
          .filter((actor) => actor.id === userId)
          .map((actor) =>
            [actor.first_name, actor.last_name].filter(Boolean).join(" "),
          )[0] || "Owner",
    })),
    verification: "owner_reported",
  };
  if (field.kind === "document") {
    const doc = await documentFor(field, t);
    if (!doc) return null;
    result.value = { name: doc.name };
    result.verification = "source_available";
  } else if (field.evidence_source_id && (await documentFor(field, t)))
    result.verification = "owner_reported";
  return result;
}
async function renderMany(fields, t) {
  if (!fields.length) return [];
  const actors = await User.findAll({
    where: {
      id: [...new Set(fields.flatMap((field) => field.attribution_user_ids))],
    },
    attributes: ["id", "first_name", "last_name"],
    transaction: t,
  });
  return (
    await Promise.all(fields.map((field) => render(field, t, actors)))
  ).filter(Boolean);
}
async function eligible(userId, propertyId, payload, t) {
  const r = await relation(userId, propertyId, t, true);
  const authority = await Authority.findOne({
    where: {
      property_id: id(propertyId),
      user_id: id(userId),
      relationship_id: r.id,
      relationship_version: version(r),
      purpose: "home_handover",
      scope: "own_attestation",
      revoked: false,
    },
    transaction: t,
  });
  if (!authority) fail("Explicit home handover authority is required", 403);
  const recipient = await relation(payload.recipientUserId, propertyId, t);
  if (
    Number(payload.recipientUserId) === Number(userId) ||
    !["buyer", "owner"].includes(recipient.relationship_type)
  )
    fail("Choose an eligible incoming owner");
  if (payload.purpose !== "home_handover") fail("Unsupported purpose");
  const ids = payload.fieldRevisionIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 40 ||
    new Set(ids.map(Number)).size !== ids.length
  )
    fail("Select distinct field revisions");
  const fields = await Field.findAll({
    where: { id: ids.map(id), property_id: id(propertyId), status: "current" },
    transaction: t,
  });
  if (fields.length !== ids.length)
    fail("Selected fields changed; review a fresh preview", 409);
  for (const f of fields) {
    if (f.author_user_id !== Number(userId))
      fail("Only your own attributed statement can be offered", 403);
    for (const actor of f.attribution_user_ids) {
      if (actor === Number(userId)) continue;
      const a = await Approval.findOne({
        where: {
          field_id: f.id,
          user_id: actor,
          recipient_user_id: id(payload.recipientUserId),
          purpose: payload.purpose,
        },
        transaction: t,
      });
      const ar = await relation(actor, propertyId, t);
      if (
        !a ||
        a.relationship_id !== ar.id ||
        a.relationship_version !== version(ar)
      )
        fail(
          "A selected field requires its other attributed owner approval",
          409,
        );
    }
    if (f.kind === "document") {
      const release = await Approval.findOne({
        where: {
          field_id: f.id,
          user_id: id(userId),
          recipient_user_id: id(payload.recipientUserId),
          purpose: payload.purpose,
          authority_kind: "document_release",
          source_revision: f.source_revision,
          relationship_id: r.id,
          relationship_version: version(r),
        },
        transaction: t,
      });
      if (!release)
        fail(
          "Document controller and onward-release authority must be confirmed for this recipient and source version",
          409,
        );
    }
    if (f.kind === "document" && !(await documentFor(f, t)))
      fail("A selected document is unavailable; review a fresh preview", 409);
  }
  return { r, fields };
}
class HomeHandoverService {
  static async authorize(u, p, b) {
    return atomic(u, p, "authority", b, async (t) => {
      const r = await relation(u, p, t, true);
      if (
        b.purpose !== "home_handover" ||
        b.scope !== "own_attestation" ||
        b.acknowledge !== true
      )
        fail(
          "Confirm authority to disclose your own attributed fields for home handover",
        );
      const a = await Authority.create(
        {
          property_id: id(p),
          user_id: id(u),
          relationship_id: r.id,
          relationship_version: version(r),
          purpose: b.purpose,
          scope: b.scope,
          revoked: false,
        },
        { transaction: t },
      );
      return { id: a.id, purpose: a.purpose, scope: a.scope };
    });
  }

  static async savePlan(u, p, b) {
    return atomic(u, p, "plan", b, async (t) => {
      const r = await relation(u, p, t);
      if (typeof b.text !== "string" || !b.text.trim() || b.text.length > 4000)
        fail("Plan text is required");
      const plan = await Plan.create(
        {
          user_id: id(u),
          property_id: id(p),
          relationship_id: r.id,
          text: b.text.trim(),
        },
        { transaction: t },
      );
      return { id: plan.id, text: plan.text, private: true };
    });
  }
  static async record(u, p, b) {
    return atomic(u, p, "record", b, async (t) => {
      const r = await relation(u, p, t, true);
      const attrs = b.attributionUserIds || [id(u)];
      if (
        !Array.isArray(attrs) ||
        !attrs.includes(id(u)) ||
        attrs.length > 5 ||
        new Set(attrs).size !== attrs.length
      )
        fail("Invalid attributions");
      for (const a of attrs) await relation(a, p, t, true);
      if (mixedPrivateFields(b.work) || mixedPrivateFields(b.care))
        fail("Record payment amounts in the separate private cost field");
      const values = Object.entries({
        work: b.work,
        care: b.care,
        cost: b.cost,
        document: b.document,
      }).filter(([, v]) => v !== undefined && v !== null);
      if (!values.length) fail("Provide a completed work or care statement");
      let e = null,
        sourceRevision = null;
      if (b.evidenceSourceId) {
        e = await EvidenceSource.findOne({
          where: { id: id(b.evidenceSourceId), property_id: id(p) },
          transaction: t,
        });
        if (!e) fail("Evidence not found", 404);
        const link = await PropertyDocument.findOne({
          where: {
            id: e.property_document_id,
            property_id: id(p),
            is_active: true,
          },
          transaction: t,
        });
        const doc =
          link &&
          (await UserDocument.findOne({
            where: {
              id: link.user_document_id,
              user_id: id(u),
              is_active: true,
            },
            transaction: t,
          }));
        if (!doc || (e.user_document_id && e.user_document_id !== doc.id))
          fail("Private evidence not found", 404);
        sourceRevision = hash([
          doc.id,
          doc.updatedAt || doc.updated_at,
          doc.file_path,
        ]);
      }
      const household = (
        await PropertyPerson.findAll({
          where: { property_id: id(p), relationship_status: "active" },
          transaction: t,
        })
      )
        .filter(
          (x) =>
            current(x) &&
            ["owner", "seller", "tenant", "landlord"].includes(
              x.relationship_type,
            ),
        )
        .map((x) => ({ id: x.id, userId: x.user_id, version: version(x) }));
      const key = crypto.randomUUID();
      const fields = [];
      for (const [kind, value] of values) {
        if (kind === "document") {
          if (value !== true || !e)
            fail("A document requires separately controlled evidence");
        } else if (kind === "cost") {
          if (
            !value ||
            typeof value !== "object" ||
            !Number.isFinite(value.amount) ||
            value.amount < 0 ||
            value.currency !== "GBP" ||
            Object.keys(value).some((k) => !["amount", "currency"].includes(k))
          )
            fail("Cost requires an exact GBP amount");
        } else if (
          typeof value !== "string" ||
          !value.trim() ||
          value.length > 3000
        )
          fail("Invalid statement text");
        const fact = await PropertyFact.create(
          {
            property_id: id(p),
            fact_namespace: "handover",
            fact_type: kind,
            value_json: value,
            created_by_user_id: id(u),
            created_from: "manual",
            source_access: "unknown",
            verification_status: "user_confirmed",
            is_current: true,
          },
          { transaction: t },
        );
        fields.push(
          await Field.create(
            {
              property_id: id(p),
              property_fact_id: fact.id,
              author_user_id: id(u),
              relationship_id: r.id,
              household_relationships: household,
              statement_key: key,
              revision: 1,
              kind,
              value_json: value,
              attribution_user_ids: attrs,
              evidence_source_id: e?.id || null,
              source_revision: sourceRevision,
              status: "current",
            },
            { transaction: t },
          ),
        );
      }
      return {
        id: key,
        revision: 1,
        fields: await renderMany(fields, t),
      };
    });
  }
  static async preview(u, p, b) {
    return db.transaction(async (t) => {
      const { fields } = await eligible(u, p, b, t);
      return {
        recipientUserId: id(b.recipientUserId),
        purpose: b.purpose,
        fields: await renderMany(fields, t),
        omitted: [],
        previewToken: hash([
          id(u),
          id(p),
          id(b.recipientUserId),
          b.purpose,
          fields.map((f) => f.id).sort((a, b) => a - b),
        ]),
      };
    });
  }
  static async offer(u, p, b) {
    return atomic(u, p, "offer", b, async (t) => {
      const { r, fields } = await eligible(u, p, b, t);
      const token = hash([
        id(u),
        id(p),
        id(b.recipientUserId),
        b.purpose,
        fields.map((f) => f.id).sort((a, b) => a - b),
      ]);
      if (b.previewToken !== token)
        fail("Review this exact selection before sharing", 409);
      const offer = await Offer.create(
        {
          property_id: id(p),
          sender_user_id: id(u),
          sender_relationship_id: r.id,
          sender_relationship_version: version(r),
          recipient_user_id: id(b.recipientUserId),
          purpose: b.purpose,
          status: "pending",
          expires_at: new Date(Date.now() + 7 * 86400000),
        },
        { transaction: t },
      );
      for (const f of fields)
        await OfferField.create(
          { offer_id: offer.id, field_id: f.id },
          { transaction: t },
        );
      return {
        id: offer.id,
        status: "pending",
        fieldRevisionIds: fields.map((f) => f.id),
      };
    });
  }
  static async accept(u, p, offerId, b) {
    return atomic(
      u,
      p,
      "accept",
      { ...b, resourceId: id(offerId) },
      async (t) => {
        const offer = await Offer.findOne({
          where: {
            id: id(offerId),
            property_id: id(p),
            recipient_user_id: id(u),
          },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (!offer) fail("Handover not found", 404);
        if (offer.status === "accepted")
          return { id: offer.id, status: "accepted" };
        if (
          offer.status !== "pending" ||
          new Date(offer.expires_at) <= new Date()
        )
          fail("Handover unavailable", 409);
        const sender = await relation(offer.sender_user_id, p, t, true);
        if (
          sender.id !== offer.sender_relationship_id ||
          version(sender) !== offer.sender_relationship_version
        )
          fail("Sender authority changed; prepare a new handover", 409);
        const r = await relation(u, p, t);
        if (!["buyer", "owner"].includes(r.relationship_type))
          fail("Incoming owner relationship required", 403);
        const links = await OfferField.findAll({
          where: { offer_id: offer.id },
          transaction: t,
        });
        await eligible(
          offer.sender_user_id,
          p,
          {
            recipientUserId: id(u),
            purpose: offer.purpose,
            fieldRevisionIds: links.map((l) => l.field_id),
          },
          t,
        );
        await offer.update(
          {
            status: "accepted",
            accepted_at: new Date(),
            recipient_relationship_id: r.id,
            recipient_relationship_version: version(r),
          },
          { transaction: t },
        );
        return { id: offer.id, status: "accepted" };
      },
    );
  }
  static async read(u, p, offerId, transaction) {
    const run = transaction ? fn=>fn(transaction) : fn=>db.transaction(fn);
    return run(async (t) => {
      const r = await relation(u, p, t);
      const offer = await Offer.findOne({
        where: {
          id: id(offerId),
          property_id: id(p),
          recipient_user_id: id(u),
        },
        transaction: t,
      });
      if (!offer) fail("Handover not found", 404);
      if (offer.status === "withdrawn")
        return { id: offer.id, status: "withdrawn", fields: [] };
      if (
        offer.status !== "accepted" ||
        offer.recipient_relationship_id !== r.id ||
        offer.recipient_relationship_version !== version(r)
      )
        fail("Handover not found", 404);
      const links = await OfferField.findAll({
        where: { offer_id: offer.id },
        transaction: t,
      });
      const fields = await Field.findAll({
        where: {
          id: links.map((l) => l.field_id),
          property_id: id(p),
          status: "current",
        },
        transaction: t,
      });
      return {
        id: offer.id,
        status: offer.status,
        fields: (await renderMany(fields, t)).filter(Boolean),
      };
    });
  }
  static async withdraw(u, p, offerId, b) {
    return atomic(
      u,
      p,
      "withdraw",
      { ...b, resourceId: id(offerId) },
      async (t) => {
        const offer = await Offer.findOne({
          where: { id: id(offerId), property_id: id(p), sender_user_id: id(u) },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (!offer) fail("Handover not found", 404);
        await offer.update({ status: "withdrawn" }, { transaction: t });
        return { id: offer.id, status: "withdrawn" };
      },
    );
  }
  static async approve(u, p, fieldId, b) {
    return atomic(
      u,
      p,
      "approve",
      { ...b, resourceId: id(fieldId) },
      async (t) => {
        const r = await relation(u, p, t, true);
        const f = await Field.findOne({
          where: { id: id(fieldId), property_id: id(p), status: "current" },
          transaction: t,
        });
        if (!f || !f.attribution_user_ids.includes(id(u)))
          fail("Field not found", 404);
        await relation(b.recipientUserId, p, t);
        if (b.purpose !== "home_handover") fail("Unsupported purpose");
        const [approval] = await Approval.findOrCreate({
          where: {
            field_id: f.id,
            user_id: id(u),
            recipient_user_id: id(b.recipientUserId),
            purpose: b.purpose,
          },
          defaults: { relationship_id: r.id, relationship_version: version(r) },
          transaction: t,
        });
        await approval.update(
          { relationship_id: r.id, relationship_version: version(r) },
          { transaction: t },
        );
        return { fieldRevisionId: f.id, approved: true };
      },
    );
  }
  static async retract(u, p, fieldId, b) {
    return atomic(
      u,
      p,
      "retract",
      { ...b, resourceId: id(fieldId) },
      async (t) => {
        const f = await Field.findOne({
          where: { id: id(fieldId), property_id: id(p), author_user_id: id(u) },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (!f) fail("Field not found", 404);
        await f.update({ status: "retracted" }, { transaction: t });
        return { fieldRevisionId: f.id, status: "retracted" };
      },
    );
  }
  static async releaseDocument(u, p, fieldId, b) {
    return atomic(
      u,
      p,
      "document_release",
      { ...b, resourceId: id(fieldId) },
      async (t) => {
        const r = await relation(u, p, t, true);
        const f = await Field.findOne({
          where: {
            id: id(fieldId),
            property_id: id(p),
            author_user_id: id(u),
            kind: "document",
            status: "current",
          },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (!f || !(await documentFor(f, t)))
          fail("Current controlled document not found", 404);
        await relation(b.recipientUserId, p, t);
        if (
          b.purpose !== "home_handover" ||
          b.controller !== true ||
          b.onwardAuthority !== true ||
          b.thirdPartyReviewed !== true
        )
          fail(
            "Unresolved source control or onward-release authority; share the statement only",
            409,
          );
        const [release] = await Approval.findOrCreate({
          where: {
            field_id: f.id,
            user_id: id(u),
            recipient_user_id: id(b.recipientUserId),
            purpose: b.purpose,
          },
          defaults: {
            authority_kind: "document_release",
            source_revision: f.source_revision,
            relationship_id: r.id,
            relationship_version: version(r),
          },
          transaction: t,
        });
        await release.update(
          {
            authority_kind: "document_release",
            source_revision: f.source_revision,
            relationship_id: r.id,
            relationship_version: version(r),
          },
          { transaction: t },
        );
        return {
          fieldRevisionId: f.id,
          recipientUserId: id(b.recipientUserId),
          purpose: b.purpose,
          sourceRevision: f.source_revision,
          releaseAuthorised: true,
        };
      },
    );
  }
  static async document(u, p, offerId, fieldId) {
    const result = await this.read(u, p, offerId);
    if (
      !result.fields.some((f) => f.id === id(fieldId) && f.kind === "document")
    )
      fail("Document not found", 404);
    const field = await Field.findByPk(id(fieldId));
    const doc = field && (await documentFor(field));
    if (!doc) fail("Document not found", 404);
    // Recheck the grant after resolving the file; never trust a cached download URL.
    if (
      !(await this.read(u, p, offerId)).fields.some((f) => f.id === id(fieldId))
    )
      fail("Document not found", 404);
    return doc;
  }
  static async correct(u, p, fieldId, b) {
    return atomic(
      u,
      p,
      "correct",
      { ...b, resourceId: id(fieldId) },
      async (t) => {
        await relation(u, p, t, true);
        const previous = await Field.findOne({
          where: {
            id: id(fieldId),
            property_id: id(p),
            author_user_id: id(u),
            status: "current",
          },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        if (!previous) fail("Current field not found", 404);
        if (
          !Number.isInteger(b.expectedRevision) ||
          b.expectedRevision !== previous.revision
        )
          fail("Statement revision changed", 409);
        if (!["work", "care", "cost"].includes(previous.kind))
          fail("Replace document disclosure with a newly authorised source");
        if (mixedPrivateFields(b.value))
          fail("Record payment amounts in the separate private cost field");
        if (previous.kind === "cost") {
          if (
            !b.value ||
            typeof b.value !== "object" ||
            !Number.isFinite(b.value.amount) ||
            b.value.amount < 0 ||
            b.value.currency !== "GBP" ||
            Object.keys(b.value).some(
              (k) => !["amount", "currency"].includes(k),
            )
          )
            fail("Cost requires an exact GBP amount");
        } else if (
          typeof b.value !== "string" ||
          !b.value.trim() ||
          b.value.length > 3000
        )
          fail("Invalid replacement statement");
        const fact = await PropertyFact.create(
          {
            property_id: id(p),
            fact_namespace: "handover",
            fact_type: previous.kind,
            value_json: b.value,
            created_by_user_id: id(u),
            created_from: "manual",
            source_access: "unknown",
            verification_status: "user_confirmed",
            is_current: true,
          },
          { transaction: t },
        );
        await previous.update({ status: "superseded" }, { transaction: t });
        await PropertyFact.update(
          { is_current: false },
          { where: { id: previous.property_fact_id }, transaction: t },
        );
        const next = await Field.create(
          {
            ...plain(previous),
            id: undefined,
            createdAt: undefined,
            updatedAt: undefined,
            property_fact_id: fact.id,
            value_json: b.value,
            revision: previous.revision + 1,
            status: "current",
          },
          { transaction: t },
        );
        return { field: await render(next, t), supersedes: previous.id };
      },
    );
  }
  static async workspace(u, p, query = {}) {
    const r = await relation(u, p);
    const people = await PropertyPerson.findAll({
      where: { property_id: id(p), relationship_status: "active" },
    });
    const eligiblePeople = people.filter(
      (x) =>
        current(x) &&
        ["buyer", "owner"].includes(x.relationship_type) &&
        x.user_id !== id(u),
    );
    const users = eligiblePeople.length
      ? await User.findAll({
          where: { id: eligiblePeople.map((x) => x.user_id) },
          attributes: ["id", "first_name", "last_name"],
        })
      : [];
    const namedRecipient = query.recipientUserId
      ? eligiblePeople.find(
          (person) => person.user_id === id(query.recipientUserId),
        )
      : eligiblePeople.filter((person) => person.relationship_type === "buyer")
            .length === 1
        ? eligiblePeople.find((person) => person.relationship_type === "buyer")
        : null;
    if (query.recipientUserId && !namedRecipient)
      fail("Eligible recipient not found", 404);
    const allApprovals = await Approval.findAll({
      where: {
        recipient_user_id: eligiblePeople.map((person) => person.user_id),
        purpose: "home_handover",
      },
    });
    const validApproval = (approval) =>
      people.some(
        (person) =>
          current(person) &&
          person.user_id === approval.user_id &&
          person.id === approval.relationship_id &&
          version(person) === approval.relationship_version,
      );
    const fields = await Field.findAll({
      where: { property_id: id(p), author_user_id: id(u), status: "current" },
      order: [["id", "ASC"]],
    });
    const statements = new Map();
    for (const f of fields) {
      if (!statements.has(f.statement_key))
        statements.set(f.statement_key, {
          id: f.statement_key,
          revision: f.revision,
          fields: [],
        });
      const shown = await render(f);
      if (shown) {
        const missing = f.attribution_user_ids.filter(
          (actor) =>
            actor !== id(u) &&
            !allApprovals.some(
              (approval) =>
                approval.field_id === f.id &&
                approval.user_id === actor &&
                approval.recipient_user_id === namedRecipient?.user_id &&
                validApproval(approval),
            ),
        );
        const releasedRecipientUserIds = allApprovals
          .filter(
            (approval) =>
              approval.field_id === f.id &&
              approval.user_id === id(u) &&
              approval.authority_kind === "document_release" &&
              approval.source_revision === f.source_revision &&
              validApproval(approval),
          )
          .map((approval) => approval.recipient_user_id);
        statements.get(f.statement_key).fields.push({
          ...shown,
          eligible: missing.length === 0,
          defaultSelected:
            missing.length === 0 && ["work", "care"].includes(f.kind),
          requiredApprovalUserIds: missing,
          releasedRecipientUserIds,
        });
      }
    }
    const reviewFields = await Field.findAll({
      where: { property_id: id(p), status: "current" },
    });
    const approvalRequests = [];
    for (const field of reviewFields.filter(
      (field) =>
        field.author_user_id !== id(u) &&
        field.attribution_user_ids.includes(id(u)),
    )) {
      const shown = await render(field);
      if (shown)
        approvalRequests.push({
          field: shown,
          approvedRecipientUserIds: allApprovals
            .filter(
              (approval) =>
                approval.field_id === field.id &&
                approval.user_id === id(u) &&
                validApproval(approval),
            )
            .map((approval) => approval.recipient_user_id),
        });
    }
    const offers = await Offer.findAll({
      where: {
        property_id: id(p),
        [Op.or]: [{ sender_user_id: id(u) }, { recipient_user_id: id(u) }],
      },
      attributes: ["id", "status", "sender_user_id", "recipient_user_id"],
    });
    const plans = await Plan.findAll({
      where: { property_id: id(p), user_id: id(u) },
    });
    const address = await PropertyAddress.findOne({
      where: { property_id: id(p), is_current: true },
    });
    const authority = await Authority.findOne({
      where: {
        property_id: id(p),
        user_id: id(u),
        relationship_id: r.id,
        relationship_version: version(r),
        purpose: "home_handover",
        scope: "own_attestation",
        revoked: false,
      },
    });
    return {
      approvalRequests,
      eligibilityRecipientUserId: namedRecipient?.user_id || null,
      hasHandoverAuthority: Boolean(authority),
      currentUserId: id(u),
      property: { id: id(p), label: address?.address_line_1 || `Home ${p}` },
      canManage: owner(r),
      role: r.relationship_type,
      recipients: users.map((x) => ({
        id: x.id,
        relationshipType: eligiblePeople.find(
          (person) => person.user_id === x.id,
        )?.relationship_type,
        label: [x.first_name, x.last_name].filter(Boolean).join(" "),
      })),
      statements: [...statements.values()],
      plans: plans.map((x) => ({
        id: x.id,
        text: x.text,
        private: true,
        active: x.relationship_id === r.id,
      })),
      offers: offers.map((x) => ({
        id: x.id,
        status: x.status,
        senderId: x.sender_user_id,
        recipientId: x.recipient_user_id,
      })),
    };
  }
  static async plans(u, p) {
    const plans = await Plan.findAll({
      where: { user_id: id(u), property_id: id(p) },
    });
    const relationship = await PropertyPerson.findOne({
      where: {
        user_id: id(u),
        property_id: id(p),
        relationship_status: "active",
      },
    });
    return {
      plans: plans.map((plan) => ({
        id: plan.id,
        text: plan.text,
        propertyId: plan.property_id,
        private: true,
        active:
          current(relationship) && relationship.id === plan.relationship_id,
      })),
    };
  }
  static async discoveryDocuments(u, p) {
    await relation(u, p);
    const links = await PropertyDocument.findAll({
      where: { property_id: id(p), is_active: true },
    });
    if (!links.length) return [];
    return UserDocument.findAll({
      where: {
        id: links.map((link) => link.user_document_id),
        user_id: id(u),
        is_active: true,
      },
      attributes: ["id", "name", "text_content"],
    });
  }
  static async currentRecordFields(u, p) {
    const r = await relation(u, p);
    const fields = await Field.findAll({
      where: { property_id: id(p), status: "current" },
    });
    const visible = fields.filter(
      (f) =>
        f.author_user_id === id(u) ||
        (["work", "care"].includes(f.kind) &&
          f.household_relationships.some(
            (a) => a.id === r.id && a.version === version(r),
          )),
    );
    return renderMany(visible);
  }
  static async readableFields(u, p, options = {}) {
    const relationship = await relation(u, p);
    const where = { property_id: id(p), status: "current" };
    if (options.factIds) where.property_fact_id = options.factIds;
    const fields = await Field.findAll({ where });
    if (!fields.length) return [];
    const links = await OfferField.findAll({
      where: { field_id: fields.map((field) => field.id) },
    });
    const offers = links.length
      ? await Offer.findAll({
          where: {
            id: [...new Set(links.map((link) => link.offer_id))],
            property_id: id(p),
            recipient_user_id: id(u),
            status: "accepted",
            recipient_relationship_id: relationship.id,
            recipient_relationship_version: version(relationship),
          },
        })
      : [];
    const granted = new Set(
      links
        .filter((link) => offers.some((offer) => offer.id === link.offer_id))
        .map((link) => link.field_id),
    );
    const visible = fields.filter(
      (field) =>
        granted.has(field.id) ||
        field.author_user_id === id(u) ||
        (["work", "care"].includes(field.kind) &&
          field.household_relationships.some(
            (a) =>
              a.id === relationship.id && a.version === version(relationship),
          )),
    );
    return renderMany(visible);
  }
}
HomeHandoverService.policy = { current, owner, version, hash };
module.exports = HomeHandoverService;
