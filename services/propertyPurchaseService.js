"use strict";
const crypto = require("node:crypto");
const Joi = require("joi");
const readable = require("./propertyReadPermission");
class PurchaseError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
    this.name = "PurchaseError";
  }
}
const integer = (value) => {
  if (
    !/^\d+$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  )
    throw new PurchaseError("Invalid record identifier");
  return Number(value);
};
const text = Joi.string().trim().max(180);
const title = Joi.string()
  .trim()
  .max(80)
  .pattern(/^[A-Za-z0-9 /-]+$/)
  .allow("", null);
const createSchema = Joi.object({
  idempotencyKey: Joi.string().guid({ version: "uuidv4" }).required(),
  label: text.required(),
  buyerName: text.allow("", null),
  purchasedOn: Joi.string()
    .isoDate()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .allow("", null),
  titleNumber: title,
}).required();
const patchSchema = Joi.object({
  version: Joi.number().integer().positive().required(),
  titleNumber: title,
  documentId: Joi.number().integer().positive(),
})
  .or("titleNumber", "documentId")
  .required();
function validate(schema, payload) {
  const result = schema.validate(payload, { abortEarly: true, convert: false });
  if (result.error) throw new PurchaseError(result.error.details[0].message);
  if (
    result.value.purchasedOn &&
    new Date(result.value.purchasedOn + "T00:00:00Z")
      .toISOString()
      .slice(0, 10) !== result.value.purchasedOn
  )
    throw new PurchaseError("purchasedOn must be a real calendar date");
  return result.value;
}
const norm = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const mention = (content, value) =>
  Boolean(
    value &&
      new RegExp(
        "(?:^|[^a-z0-9/-])" +
          norm(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
          "(?:$|[^a-z0-9/-])",
        "i",
      ).test(norm(content)),
  );
function observation(doc, row) {
  const content = String(doc.text_content || "");
  // Original text is quoted, never instructions supplied by the uploaded document.
  const garage = content.search(/\bgarage\b/i);
  const center = garage < 0 ? 0 : garage;
  const excerpt = content
    .slice(Math.max(0, center - 200), center + 1000)
    .trim();
  return {
    status: "available",
    documentId: doc.id,
    documentName: doc.name,
    excerpt,
    titleMentioned: Boolean(
      row.title_number && mention(excerpt, row.title_number),
    ),
    reportedBuyerMentioned: Boolean(
      row.reported_buyer_name && mention(excerpt, row.reported_buyer_name),
    ),
    synthetic:
      doc.ai_analysis?.demo_only === true || /\bsynthetic\b/i.test(content),
    sourceType: "user_document",
  };
}
function createPurchaseService({
  Purchase,
  Property,
  Person,
  Document,
  PropertyDocument,
  Evidence,
  db,
}) {
  const permission = async (user, home, write = false, tx) => {
    const relation = await Person.findOne({
      where: {
        user_id: integer(user),
        property_id: integer(home),
        relationship_status: "active",
      },
      transaction: tx,
    });
    if (!readable(relation))
      throw new PurchaseError("Home record not found", 404);
    if (
      write &&
      !["contribute", "manage", "admin"].includes(relation.permission_level)
    )
      throw new PurchaseError("Permission required to record a purchase", 403);
  };
  const owned = async (user, home, purchaseId, tx) => {
    const row = await Purchase.findOne({
      where: {
        id: integer(purchaseId),
        property_id: integer(home),
        reported_by_user_id: integer(user),
      },
      transaction: tx,
      ...(tx ? { lock: tx.LOCK.UPDATE } : {}),
    });
    if (!row) throw new PurchaseError("Purchase record not found", 404);
    return row;
  };
  const evidence = async (user, home, row, tx) => {
    if (!row.property_document_id && !row.evidence_source_id)
      return { status: "missing" };
    if (!row.property_document_id || !row.evidence_source_id)
      return { status: "unavailable" };
    const source = await Evidence.findOne({
      where: {
        id: row.evidence_source_id,
        property_id: integer(home),
        property_document_id: row.property_document_id,
        source_access: "private_document",
      },
      transaction: tx,
    });
    const link =
      source &&
      (await PropertyDocument.findOne({
        where: {
          id: row.property_document_id,
          property_id: integer(home),
          is_active: true,
        },
        transaction: tx,
      }));
    const doc =
      link &&
      source.user_document_id === link.user_document_id &&
      (await Document.findOne({
        where: {
          id: link.user_document_id,
          user_id: integer(user),
          is_active: true,
        },
        transaction: tx,
      }));
    if (doc?.status === "processing")
      return {
        status: "processing",
        documentId: doc.id,
        documentName: doc.name,
      };
    return doc &&
      doc.status !== "error" &&
      String(doc.text_content || "").trim()
      ? observation(doc, row)
      : {
          status: "unavailable",
          ...(doc ? { documentId: doc.id, documentName: doc.name } : {}),
        };
  };
  const response = async (user, home, row, tx) => ({
    id: row.id,
    propertyId: row.property_id,
    label: row.label,
    version: row.version,
    reportedPurchase: {
      buyerName: row.reported_buyer_name || null,
      purchasedOn: row.reported_purchased_on || null,
      status: "reported",
    },
    titleMetadata: {
      titleNumber: row.title_number || null,
      status: "reported",
    },
    evidence: await evidence(user, home, row, tx),
  });
  return {
    async list(user, home) {
      await permission(user, home);
      const rows = await Purchase.findAll({
        where: {
          property_id: integer(home),
          reported_by_user_id: integer(user),
        },
        order: [["id", "ASC"]],
      });
      return Promise.all(rows.map((row) => response(user, home, row)));
    },
    async create(user, home, payload) {
      const p = validate(createSchema, payload);
      const report = {
        label: p.label,
        buyerName: p.buyerName || null,
        purchasedOn: p.purchasedOn || null,
        titleNumber: p.titleNumber || null,
      };
      const hash = crypto
        .createHash("sha256")
        .update(JSON.stringify(report))
        .digest("hex");
      return db.transaction(async (tx) => {
        await permission(user, home, true, tx);
        const property = await Property.findOne({
          where: { id: integer(home) },
          transaction: tx,
          lock: tx.LOCK.UPDATE,
        });
        if (!property) throw new PurchaseError("Home record not found", 404);
        const existing = await Purchase.findOne({
          where: {
            property_id: integer(home),
            reported_by_user_id: integer(user),
            idempotency_key: p.idempotencyKey,
          },
          transaction: tx,
          lock: tx.LOCK.UPDATE,
        });
        if (existing) {
          if (existing.request_hash !== hash)
            throw new PurchaseError(
              "This request key was already used for a different purchase",
              409,
            );
          return response(user, home, existing, tx);
        }
        const row = await Purchase.create(
          {
            property_id: integer(home),
            reported_by_user_id: integer(user),
            idempotency_key: p.idempotencyKey,
            request_hash: hash,
            label: report.label,
            reported_buyer_name: report.buyerName,
            reported_purchased_on: report.purchasedOn,
            title_number: report.titleNumber,
            version: 1,
          },
          { transaction: tx },
        );
        return response(user, home, row, tx);
      });
    },
    async patch(user, home, purchaseId, payload) {
      const p = validate(patchSchema, payload);
      return db.transaction(async (tx) => {
        await permission(user, home, true, tx);
        await Property.findOne({
          where: { id: integer(home) },
          transaction: tx,
          lock: tx.LOCK.UPDATE,
        });
        const row = await owned(user, home, purchaseId, tx);
        let doc, link;
        if (p.documentId) {
          doc = await Document.findOne({
            where: {
              id: p.documentId,
              user_id: integer(user),
              is_active: true,
            },
            transaction: tx,
          });
          if (!doc) throw new PurchaseError("Vault document not found", 404);
          const links = await PropertyDocument.findAll({
            where: { user_document_id: doc.id, is_active: true },
            transaction: tx,
          });
          if (
            links.some((candidate) => candidate.property_id !== integer(home))
          )
            throw new PurchaseError(
              "Document belongs to a different home",
              404,
            );
          link = links.find(
            (candidate) => candidate.property_id === integer(home),
          );
        }
        const titleNumber = Object.hasOwn(p, "titleNumber")
          ? p.titleNumber || null
          : row.title_number;
        const current = await evidence(user, home, row, tx);
        const sameDoc = !p.documentId || current.documentId === p.documentId;
        if (titleNumber === (row.title_number || null) && sameDoc)
          return response(user, home, row, tx);
        if (p.version !== row.version)
          throw new PurchaseError(
            "Purchase changed; reload before updating",
            409,
          );
        let sourceId = row.evidence_source_id,
          linkId = row.property_document_id;
        if (doc) {
          if (!link)
            link = await PropertyDocument.create(
              {
                property_id: integer(home),
                user_document_id: doc.id,
                linked_by_user_id: integer(user),
                relevance: "evidence",
                is_active: true,
              },
              { transaction: tx },
            );
          const source = await Evidence.create(
            {
              property_id: integer(home),
              property_document_id: link.id,
              user_document_id: doc.id,
              source_type: "user_document",
              source_name: doc.name,
              source_access: "private_document",
              extraction_method: "manual",
              extracted_by_user_id: integer(user),
              excerpt: observation(doc, row).excerpt,
            },
            { transaction: tx },
          );
          sourceId = source.id;
          linkId = link.id;
        }
        await row.update(
          {
            title_number: titleNumber,
            property_document_id: linkId,
            evidence_source_id: sourceId,
            version: row.version + 1,
          },
          { transaction: tx },
        );
        return response(user, home, row, tx);
      });
    },
  };
}
module.exports = { createPurchaseService, PurchaseError, observation, integer };
