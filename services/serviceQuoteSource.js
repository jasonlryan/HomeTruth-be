const { createHash } = require('node:crypto');
const HomeItem = require('../models/homeItem');
const HomeItemEvidence = require('../models/homeItemEvidence');
const { UserDocument } = require('../models');
const { currentVisits } = require('./itemVisits');
const { readable } = require('./itemSource');
// Resolve only the exact reminder basis. A provider's name is not a contact or preference.
module.exports = async function serviceQuoteSource(userId, propertyId, task, transaction, QuoteError) {
  const fail = message => { throw new QuoteError(message, 409); };
  if (task.status !== 'open' || !task.due_date) fail('This service reminder is no longer open.');
  const item = await HomeItem.findOne({ where: { id: task.source_id, property_id: propertyId, archived: false }, transaction, lock: transaction.LOCK.UPDATE });
  if (!item) fail('The reminder item is unavailable.');
  const visit = currentVisits(item.record.history || []).find(row => row.eventId === task.metadata?.eventId && row.visitId === task.metadata?.visitId);
  if (!visit || visit.status !== 'completed' || visit.type !== 'service' || visit.nextDate !== task.due_date || !visit.nextDateSource) fail('The reminder conflicts with its service history. Review the source visit.');
  let evidence = null;
  if (visit.evidenceId) {
    const link = await HomeItemEvidence.findOne({ where: { id: visit.evidenceId, item_id: item.id, match_status: 'user_confirmed' }, transaction, lock: transaction.LOCK.UPDATE });
    const doc = link && await UserDocument.findOne({ where: { id: link.user_document_id, user_id: userId, is_active: true }, transaction, lock: transaction.LOCK.UPDATE });
    if (!doc || !readable(doc)) fail('The previous visit evidence is unavailable.');
    evidence = { evidenceId: link.id, documentId: doc.id, name: doc.name, digest: createHash('sha256').update(doc.text_content).digest('hex') };
  } else if (visit.sourceKind !== 'owner_declaration' || !visit.source?.trim()) fail('The previous visit needs evidence or an explicit owner declaration.');
  const contact = visit.providerContact;
  const recipient = contact?.confirmed === true && contact.confirmedBy && contact.confirmedAt && contact.source && /^[^\s@]+@[^\s@]+\.invalid$/.test(contact.email) ? contact : null;
  const snapshot = { sourceKind: 'service_history', itemId: item.id, itemName: item.record.name, identity: { brand: item.record.identity?.brand || null, model: item.record.identity?.model || null }, dueDate: task.due_date, visit: { eventId: visit.eventId, visitId: visit.visitId, date: visit.date, description: visit.description, provider: visit.provider || null, sourceKind: visit.sourceKind, source: visit.source, nextDate: visit.nextDate, nextDateSource: visit.nextDateSource }, evidence, contact: recipient };
  return { task, evidence: null, itemId: item.id, cycle: visit.eventId, snapshot, suggestions: { recipientName: recipient?.name || visit.provider || '', recipientEmail: recipient?.email || '', scope: `Please quote for servicing ${item.record.name}. Previous service: ${visit.date || 'date unknown'}${visit.provider ? ` by ${visit.provider}` : ''}. Next due: ${task.due_date}. Please confirm proposed work, cost and availability separately.` }, contactAvailable: Boolean(recipient) };
};
