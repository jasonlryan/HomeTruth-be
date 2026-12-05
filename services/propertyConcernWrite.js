"use strict";
const { randomUUID, createHash } = require("node:crypto");
const {
  ContractError,
  validateAssociation,
  replayReceipt,
} = require("./concernAssociationContract");
const fail = (code, status = 422) => {
  throw new ContractError(code, status);
};
const plain = (row) => (row?.get ? row.get({ plain: true }) : row);
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
function createConcernWriteService({
  sequelize,
  models,
  resolveContext,
  resolveAccess,
  now = () => new Date(),
}) {
  const { Property, PropertyConcern, ConcernAssociation, ConcernAssociationRevision } = models;
  async function write(principalId, propertyId, concernId, body, creating) {
    if (
      !Number.isSafeInteger(principalId) ||
      principalId <= 0 ||
      !Number.isSafeInteger(propertyId) ||
      propertyId <= 0
    )
      fail("access_unavailable", 404);
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("invalid_input");
    if (!body.passage || !Number.isSafeInteger(body.passage.sourceId) || body.passage.sourceId <= 0)
      fail("invalid_source");
    if (
      typeof body.idempotencyKey !== "string" ||
      !body.idempotencyKey.trim() ||
      body.idempotencyKey.length > 191
    )
      fail("write_precondition_required");
    if (
      creating &&
      (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 180)
    )
      fail("invalid_concern_title");
    if (!creating && (typeof concernId !== "string" || !concernId.trim()))
      fail("concern_mismatch", 404);
    const digest = createHash("sha256")
      .update(JSON.stringify(canonical({ creating, concernId: concernId || null, body })))
      .digest("hex");
    return sequelize.transaction(async (transaction) => {
      const options = { transaction, lock: transaction.LOCK.UPDATE };
      // Match the reader lock order: relationship, home, concern, association, source.
      if (resolveAccess) await resolveAccess({ principalId, propertyId, transaction, lock: true });
      // Lock the home before locating receipts or allocating an association. This
      // serializes creation as well as corrections across every service instance.
      const home = await Property.findByPk(propertyId, options);
      if (!home) fail("access_unavailable", 404);
      const receipt = plain(
        await ConcernAssociationRevision.findOne({
          ...options,
          where: {
            property_id: propertyId,
            reviewed_by_user_id: principalId,
            idempotency_key: body.idempotencyKey,
          },
        }),
      );
      let concern;
      if (receipt) {
        concernId = receipt.concern_id;
        concern = await PropertyConcern.findOne({
          ...options,
          where: { id: concernId, property_id: propertyId },
        });
      } else if (creating) {
        concernId = randomUUID();
        concern = await PropertyConcern.create(
          {
            id: concernId,
            property_id: propertyId,
            title: body.title.trim(),
            archived_at: null,
            created_by_user_id: principalId,
          },
          { transaction },
        );
      } else {
        concern = await PropertyConcern.findOne({
          ...options,
          where: { id: concernId, property_id: propertyId },
        });
      }
      if (!concern) fail("concern_mismatch", 404);
      if (plain(concern).created_by_user_id !== principalId) fail("access_unavailable", 404);
      const associationId = receipt?.association_id || body.associationId || randomUUID();
      if (typeof associationId !== "string" || !/^[0-9a-f-]{36}$/i.test(associationId))
        fail("invalid_association_id");
      const current = await ConcernAssociation.findOne({
        ...options,
        where: { id: associationId, property_id: propertyId, concern_id: concernId },
      });
      if (body.associationId && !current) fail("association_unavailable", 404);
      if (current && plain(current).content.passage.sourceId !== body.passage.sourceId)
        fail("association_source_mismatch", 409);
      const input = { ...body, propertyId, concernId };
      const context = await resolveContext({
        principalId,
        propertyId,
        concernId,
        passage: body.passage,
        transaction,
        lock: true,
      });
      context.prior = plain(current)?.content;
      if (
        context.prior &&
        (context.prior.passage.documentId !== context.source.documentId ||
          context.prior.passage.propertyDocumentId !== context.source.propertyDocumentId)
      ) {
        fail("association_source_mismatch", 409);
      }
      context.now = now();
      if (receipt) {
        // Always perform fresh access + passage validation before revealing even
        // a content-free receipt; historical reviews confer no source access.
        const accepted = replayReceipt(input, context, receipt);
        if (receipt.request_digest !== digest) fail("idempotency_conflict", 409);
        return { ...accepted, associationId, replayed: true };
      }
      const content = validateAssociation(input, context);
      content.passage.documentId = context.source.documentId;
      content.passage.propertyDocumentId = context.source.propertyDocumentId;
      if (creating && (content.kind !== "observation" || content.decision !== "confirmed"))
        fail("reviewed_observation_anchor_required");
      if (current) await current.update({ revision: content.revision, content }, { transaction });
      else
        await ConcernAssociation.create(
          {
            id: associationId,
            property_id: propertyId,
            concern_id: concernId,
            revision: content.revision,
            content,
          },
          { transaction },
        );
      await ConcernAssociationRevision.create(
        {
          id: randomUUID(),
          association_id: associationId,
          property_id: propertyId,
          concern_id: concernId,
          revision: content.revision,
          content,
          reviewed_by_user_id: principalId,
          idempotency_key: body.idempotencyKey,
          request_digest: digest,
        },
        { transaction },
      );
      return {
        accepted: true,
        concernId,
        associationId,
        revision: content.revision,
        replayed: false,
      };
    });
  }
  return {
    createConcern: (principalId, propertyId, body) =>
      write(principalId, propertyId, null, body, true),
    reviewAssociation: (principalId, propertyId, concernId, body) =>
      write(principalId, propertyId, concernId, body, false),
  };
}
let defaultService;
function service() {
  if (!defaultService) {
    const models = require("../models");
    const sequelize = require("../config/database");
    const { createConcernEvidenceResolver } = require("./concernEvidenceResolver");
    const resolver = createConcernEvidenceResolver({ models });
    defaultService = createConcernWriteService({
      sequelize,
      models,
      resolveContext: resolver.resolveContext,
      resolveAccess: resolver.resolveAccess,
    });
  }
  return defaultService;
}
module.exports = {
  createConcernWriteService,
  createConcern: (...args) => service().createConcern(...args),
  reviewAssociation: (...args) => service().reviewAssociation(...args),
};
