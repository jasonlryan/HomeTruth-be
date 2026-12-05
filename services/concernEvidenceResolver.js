"use strict";
const currentRead = require("./propertyReadPermission");
const visibility = require("./propertyEvidenceVisibility");
const { ContractError } = require("./concernAssociationContract");
const fail = () => {
  throw new ContractError("evidence_unavailable", 404);
};
function createConcernEvidenceResolver({
  models = require("../models"),
  survey = require("./surveyPassageService"),
  now = () => new Date(),
} = {}) {
  const options = ({ transaction, lock } = {}) => ({
    transaction,
    ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  async function resolveAccess({ principalId, propertyId, ...opts }) {
    const relationship = await models.PropertyPerson.findOne({
      where: { user_id: principalId, property_id: propertyId, relationship_status: "active" },
      ...options(opts),
    });
    if (
      !Number.isSafeInteger(principalId) ||
      !Number.isSafeInteger(propertyId) ||
      !currentRead(relationship, now())
    )
      fail();
    return relationship;
  }
  async function resolveSource({ principalId, propertyId, sourceId, ...opts }) {
    if (!Number.isSafeInteger(sourceId) || sourceId < 1) fail();
    const source = await models.EvidenceSource.findOne({
      where: { id: sourceId, property_id: propertyId },
      ...options(opts),
    });
    if (!source?.user_document_id || !source.property_document_id || !source.locator) fail();
    const link = await models.PropertyDocument.findOne({
      where: {
        id: source.property_document_id,
        property_id: propertyId,
        user_document_id: source.user_document_id,
        is_active: true,
      },
      ...options(opts),
    });
    // The existing private-document policy requires the authenticated uploader.
    const document =
      link &&
      (await models.UserDocument.findOne({
        where: { id: source.user_document_id, user_id: principalId, is_active: true },
        ...options(opts),
      }));
    if (!document || !visibility(source, true)) fail();
    let page;
    try {
      page = await survey.getPage(principalId, source.user_document_id, source.page_number, {
        transaction: opts.transaction,
      });
    } catch (error) {
      if (error.statusCode && error.statusCode < 500) fail();
      throw error;
    }
    if (!survey.selectionMatchesPage(page, source.locator)) fail();
    return {
      id: source.id,
      documentId: source.user_document_id,
      documentName: document.name,
      propertyDocumentId: source.property_document_id,
      propertyId,
      readable: true,
      version: source.locator.version || `sha256:${page.digest}`,
      digest: page.digest,
      page: source.page_number,
      start: source.locator.start,
      end: source.locator.end,
      text: page.text.slice(source.locator.start, source.locator.end),
      sourceDate: source.source_date == null ? null : String(source.source_date).slice(0, 10),
    };
  }
  async function resolveContext({ principalId, propertyId, concernId, passage, ...opts }) {
    const relationship = await resolveAccess({ principalId, propertyId, ...opts });
    const row = await models.PropertyConcern.findOne({
      where: { id: concernId, property_id: propertyId },
      ...options(opts),
    });
    if (!row || row.archived_at) fail();
    const source = await resolveSource({
      principalId,
      propertyId,
      sourceId: passage?.sourceId,
      ...opts,
    });
    return {
      principalId,
      relationship,
      concern: { id: row.id, propertyId, archived: Boolean(row.archived_at) },
      source,
      now: now(),
    };
  }
  return { resolveAccess, resolveSource, resolveContext };
}
module.exports = { createConcernEvidenceResolver };
