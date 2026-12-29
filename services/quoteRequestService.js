const evidenceVisibility = require("./propertyEvidenceVisibility");
const hasCurrentReadPermission = require("./propertyReadPermission");
const db = require('../config/database');
const { isDeepStrictEqual } = require('node:util');
const { PropertyPerson, PropertyTask, EvidenceSource, PropertyDocument } = require('../models');
const { QuoteRequest, QuoteDispatch, ContractorQuotation } = require('../models/quoteRequest');
const survey = require('./surveyPassageService');
const serviceQuoteSource = require('./serviceQuoteSource');
class QuoteError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
const id = value => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new QuoteError('Invalid record identifier.');
  return n;
};
function fields(body) {
  const recipientName = typeof body.recipientName === 'string' ? body.recipientName.trim() : '';
  const recipientEmail = typeof body.recipientEmail === 'string' ? body.recipientEmail.trim().toLowerCase() : '';
  const scope = typeof body.scope === 'string' ? body.scope.trim() : '';
  if (!recipientName || recipientName.length > 180 || recipientEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.invalid$/.test(recipientEmail) || !scope || scope.length > 6000) {
    throw new QuoteError('Enter a recipient, a synthetic .invalid email address and scope (up to 6,000 characters).');
  }
  return { recipient_name: recipientName, recipient_email: recipientEmail, scope };
}
async function authorize(userId, propertyId, transaction) {
  const relationship = await PropertyPerson.findOne({ where: { property_id: propertyId, user_id: userId, relationship_status: 'active' }, transaction, lock: transaction.LOCK.UPDATE });
  if (!hasCurrentReadPermission(relationship)) throw new QuoteError('Home unavailable.', 404);
  if (!['contribute', 'manage', 'admin'].includes(relationship.permission_level)) throw new QuoteError('Permission to contribute is required.', 403);
}
async function source(userId, propertyId, taskId, transaction) {
  const reminder = await PropertyTask.findOne({ where: { id: taskId, property_id: propertyId, assigned_user_id: userId }, transaction, lock: transaction.LOCK.UPDATE });
  if (reminder?.source_type === 'system' && reminder.source_model === 'HomeItem' && reminder.task_type === 'service_due') return serviceQuoteSource(userId, propertyId, reminder, transaction, QuoteError);
  const task = await PropertyTask.findOne({ where: { id: taskId, property_id: propertyId, assigned_user_id: userId, source_type: 'manual', source_model: 'EvidenceSource' }, transaction, lock: transaction.LOCK.UPDATE });
  const evidence = task && await EvidenceSource.findOne({ where: { id: task.source_id, property_id: propertyId }, transaction, lock: transaction.LOCK.UPDATE });
  if (!evidence?.user_document_id || !evidence.locator) throw new QuoteError('The saved survey passage is unavailable.', 409);
  const link = await PropertyDocument.findOne({ where: { id: evidence.property_document_id, property_id: propertyId, user_document_id: evidence.user_document_id, is_active: true }, transaction, lock: transaction.LOCK.UPDATE });
  if (!link || !evidenceVisibility(evidence, true)) throw new QuoteError('The survey link is unavailable.', 409);
  const page = await survey.getPage(userId, evidence.user_document_id, evidence.page_number, { transaction });
  if (!survey.selectionMatchesPage(page, evidence.locator)) throw new QuoteError('The survey passage changed. Review the source again.', 409);
  const snapshot = { documentId: evidence.user_document_id, evidenceSourceId: evidence.id, pageNumber: evidence.page_number, start: evidence.locator.start, end: evidence.locator.end, digest: evidence.locator.digest, excerpt: page.text.slice(evidence.locator.start, evidence.locator.end) };
  return { task, evidence, snapshot };
}
function deliveryEvidence(snapshot) {
  if (snapshot.sourceKind !== 'service_history') return snapshot;
  return { sourceKind: 'service_history', itemName: snapshot.itemName, brand: snapshot.identity?.brand || null, model: snapshot.identity?.model || null, dueDate: snapshot.dueDate, previousServiceDate: snapshot.visit.date, description: snapshot.visit.description };
}
function same(a, b) { return isDeepStrictEqual(a, b); }
function withoutSource(result) {
  return { ...result, evidence_snapshot: null, dispatches: result.dispatches.map(delivery => ({ ...delivery, payload: { recipientName: delivery.payload.recipientName, recipientEmail: delivery.payload.recipientEmail, scope: delivery.payload.scope, synthetic: true } })) };
}
const data = row => row.toJSON ? row.toJSON() : row;
async function details(row, transaction) {
  const dispatches = await QuoteDispatch.findAll({ where: { quote_request_id: row.id }, order: [['id', 'ASC']], transaction });
  const quotation = await ContractorQuotation.findOne({ where: { quote_request_id: row.id }, transaction });
  return { ...data(row), dispatches: dispatches.map(data), quotation: quotation ? data(quotation) : null, synthetic: true, evidenceAvailable: true };
}
async function run(userId, propertyId, taskId, body, action) {
  propertyId = id(propertyId); taskId = id(taskId);
  return db.transaction(async transaction => {
    await authorize(userId, propertyId, transaction);
    let current = null, sourceError = null;
    try { current = await source(userId, propertyId, taskId, transaction); }
    catch (error) { if (!error.statusCode || error.statusCode >= 500) throw error; sourceError = error; }
    const authorizedTask = await PropertyTask.findOne({ where: { id: taskId, property_id: propertyId, assigned_user_id: userId }, transaction, lock: transaction.LOCK.UPDATE });
    const serviceReminder = authorizedTask?.source_type === 'system' && authorizedTask.source_model === 'HomeItem' && authorizedTask.task_type === 'service_due';
    const where = { property_id: propertyId, task_id: taskId, created_by_user_id: userId };
    where.source_cycle = current?.cycle || (serviceReminder ? authorizedTask.metadata?.eventId || 'unavailable-service-cycle' : 'survey');
    let row = await QuoteRequest.findOne({ where, order: [['id', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
    if (action === 'read') {
      // Keep the saved draft visible even if its evidence is no longer available.
      const task = await PropertyTask.findOne({ where: { id: taskId, property_id: propertyId, assigned_user_id: userId }, transaction });
      if (!task) throw new QuoteError('Follow-up unavailable.', 404);
      let evidenceAvailable = true, preview = null;
      try { if (sourceError) throw sourceError; preview = current; if (row && !same(current.snapshot, row.evidence_snapshot)) evidenceAvailable = false; }
      catch (error) { if (!error.statusCode || error.statusCode >= 500) throw error; evidenceAvailable = false; }
      if (!row) return { request: null, evidenceAvailable, evidence_snapshot: preview?.snapshot || null, suggestions: preview?.suggestions || null, contactAvailable: preview?.contactAvailable, source_cycle: preview?.cycle || 'survey' };
      const result = await details(row, transaction);
      return { ...(evidenceAvailable ? result : withoutSource(result)), evidenceAvailable };
    }
    if (sourceError) throw sourceError;
    if (!serviceReminder && await QuoteRequest.findOne({ where: { property_id: propertyId, task_id: taskId, created_by_user_id: userId, source_kind: 'works' }, transaction })) throw new QuoteError('Continue in the repair record.', 409);
    if (current.itemId && body.sourceCycle !== current.cycle) throw new QuoteError('This service reminder changed. Reopen it before continuing.', 409);
    if (action === 'save') {
      const values = fields(body);
      if (!row) row = await QuoteRequest.create({ ...values, property_id: propertyId, task_id: taskId, created_by_user_id: userId, source_cycle: current.cycle || 'survey', source_kind: current.itemId ? 'service_history' : 'survey', source_item_id: current.itemId || null, evidence_source_id: current.evidence?.id || null, evidence_snapshot: current.snapshot }, { transaction });
      else {
        if (row.status === 'sent' || row.status === 'ambiguous') throw new QuoteError('This request is locked after delivery. Review the recorded outcome.', 409);
        if (Object.keys(values).some(key => values[key] !== row[key]) || !same(current.snapshot, row.evidence_snapshot)) {
          if (body.revision !== row.revision) throw new QuoteError('This draft changed. Reload before editing.', 409);
          await row.update({ ...values, evidence_snapshot: current.snapshot, source_cycle: current.cycle || 'survey', source_kind: current.itemId ? 'service_history' : 'survey', source_item_id: current.itemId || null, evidence_source_id: current.evidence?.id || null, revision: row.revision + 1, approved_revision: null, approved_at: null, approved_by_user_id: null, status: 'draft' }, { transaction });
        }
      }
    } else {
      if (!row) throw new QuoteError('Save a request first.', 409);
      if (!same(current.snapshot, row.evidence_snapshot)) throw new QuoteError('The evidence revision changed. Save and review the draft again.', 409);
      if (body.revision !== row.revision) throw new QuoteError('The request changed. Reload and review it again.', 409);
      if (action === 'approve') {
        if (['sent', 'ambiguous'].includes(row.status)) throw new QuoteError('Delivery has already been recorded.', 409);
        await row.update({ approved_revision: row.revision, approved_by_user_id: userId, approved_at: new Date(), status: 'approved' }, { transaction });
      } else if (action === 'dispatch') {
        if (typeof body.requestId !== 'string' || !/^[a-zA-Z0-9-]{16,64}$/.test(body.requestId) || !['sent', 'failed', 'ambiguous'].includes(body.outcome)) throw new QuoteError('Choose a simulated outcome and valid retry key.');
        const prior = await QuoteDispatch.findOne({ where: { quote_request_id: row.id, request_key: body.requestId }, transaction });
        if (prior) {
          if (prior.revision !== row.revision || prior.outcome !== body.outcome) throw new QuoteError('Retry key already used for another delivery.', 409);
          return details(row, transaction);
        }
        if (['sent', 'ambiguous'].includes(row.status)) throw new QuoteError('Delivery already recorded; an ambiguous outcome must be reviewed before any resend.', 409);
        if (row.approved_revision !== row.revision || row.approved_by_user_id !== userId) throw new QuoteError('Approve this exact request before delivery.', 409);
        await QuoteDispatch.create({ quote_request_id: row.id, request_key: body.requestId, revision: row.revision, outcome: body.outcome, payload: { recipientName: row.recipient_name, recipientEmail: row.recipient_email, scope: row.scope, evidence: deliveryEvidence(row.evidence_snapshot), synthetic: true } }, { transaction });
        await row.update({ status: body.outcome }, { transaction });
      } else if (action === 'reconcile') {
        if (!['sent', 'failed'].includes(body.outcome)) throw new QuoteError('Choose the checked synthetic delivery result.');
        const delivery = await QuoteDispatch.findOne({ where: { id: id(body.dispatchId), quote_request_id: row.id }, transaction });
        if (!delivery || delivery.outcome !== 'ambiguous' || delivery.revision !== row.revision) throw new QuoteError('The original ambiguous delivery identity does not match.', 409);
        if (delivery.reconciled_outcome) {
          if (delivery.reconciled_outcome !== body.outcome) throw new QuoteError('A different delivery result is already recorded.', 409);
          return details(row, transaction);
        }
        if (row.status !== 'ambiguous') throw new QuoteError('No unresolved delivery is available.', 409);
        await delivery.update({ reconciled_outcome: body.outcome, reconciled_at: new Date() }, { transaction });
        await row.update({ status: body.outcome }, { transaction });
      } else if (action === 'reply') {
        if (row.status !== 'sent') throw new QuoteError('A delivered simulation is required for a synthetic reply.', 409);
        const deliveries = await QuoteDispatch.findAll({ where: { quote_request_id: row.id }, transaction });
        const dispatch = deliveries.find(item => item.outcome === 'sent' || item.reconciled_outcome === 'sent');
        if (!dispatch) throw new QuoteError('The delivered request record is unavailable.', 409);
        // The simulator is the sole reply producer. It cannot accept arbitrary external contractor claims.
        const [reply] = await ContractorQuotation.findOrCreate({ where: { quote_request_id: row.id }, defaults: { dispatch_id: dispatch.id, recipient_name: row.recipient_name, recipient_email: row.recipient_email, amount: '360.00', currency: 'GBP', vat_statement: 'Synthetic quotation: VAT included in total.', valid_until: null, scope: row.scope, synthetic: true }, transaction });
        if (!reply) throw new QuoteError('Reply could not be recorded.', 500);
      }
    }
    return { ...await details(row, transaction), evidenceAvailable: true };
  });
}
module.exports = { run, QuoteError, fields };
