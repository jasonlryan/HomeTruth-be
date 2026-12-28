const Joi = require('joi');
const { withoutDeviceProof } = require('./deviceJourneyContract');
const { isDeepStrictEqual } = require('node:util');
const { record, historyEvent, validate, ItemError, id } = require('./itemContract');
const eventSchema = historyEvent.fork(['eventId', 'visitId', 'status', 'sourceKind', 'source'], field => field.required()).keys({ source: Joi.string().trim().min(1).max(2000).required() });
const currentVisits = history => {
  const visits = new Map();
  history.filter(event => event.visitId).forEach(event => visits.set(event.visitId, event));
  return [...visits.values()];
};
module.exports = function createItemVisits({ items, Item, Evidence, Task, TaskEvent, db, now = () => new Date() }) {
  return {
    async append(user, home, itemId, payload) {
      validate(Joi.object({ version: Joi.number().integer().positive().required(), event: eventSchema.required() }).required(), payload);
      if (payload.event.recordedAt || payload.event.recordedBy || payload.event.providerContact?.confirmedAt || payload.event.providerContact?.confirmedBy) throw new ItemError('Visit audit fields are assigned by HomeTruth.');
      await items.find(user, home, itemId, true);
      return db.transaction(async transaction => {
        await items.permission(user, home, true, { transaction, lock: transaction.LOCK.UPDATE });
        const item = await items.find(user, home, itemId, true, { transaction, lock: transaction.LOCK.UPDATE });
        if (!item) throw new ItemError('Item not found', 404);
        const history = item.record.history || [];
        const event = payload.event;
        const retry = history.find(row => row.eventId === event.eventId);
        if (retry) {
          const { recordedAt, recordedBy, ...original } = retry;
          const comparable = { ...original };
          if (comparable.providerContact) { const { confirmedBy, confirmedAt, ...contact } = comparable.providerContact; comparable.providerContact = contact; }
          if (!isDeepStrictEqual(comparable, event)) throw new ItemError('This retry key already recorded another visit.', 409);
          return { id: item.id, version: item.version, record: withoutDeviceProof(item.record) };
        }
        if (item.version !== payload.version) throw new ItemError('The item changed. Reload before recording the visit.', 409);
        const previous = currentVisits(history).find(row => row.visitId === event.visitId);
        if (previous) {
          if (event.previousEventId !== previous.eventId) throw new ItemError('The visit changed. Reload before updating it.', 409);
          if (['completed', 'cancelled'].includes(previous.status)) throw new ItemError('This visit is closed. Record a new visit.', 409);
          if (previous.status === 'confirmed' && event.status === 'proposed') throw new ItemError('A confirmed booking cannot become a proposal; cancel it and record a new visit.');
          if (previous.status === event.status) throw new ItemError('Choose a new visit status.');
        } else if (event.previousEventId) throw new ItemError('Previous visit not found.', 409);
        if (!event.source.trim()) throw new ItemError('Record the source or owner declaration.');
        if (event.status === 'confirmed' && (!event.scheduledDate || !event.confirmation?.trim())) throw new ItemError('A booking needs its scheduled date and confirmation.');
        if (event.status === 'completed' && (!event.date || !event.outcome?.trim() || event.sourceKind === 'quote')) throw new ItemError('Completion needs an actual date and outcome; a quote is not completed work.');
        if (event.status === 'completed' && event.date > now().toISOString().slice(0, 10)) throw new ItemError('Completed work cannot have a future actual date. Record a proposed or confirmed visit instead.');
        if (event.nextDate && event.type !== 'service') throw new ItemError('Next-service reminders belong to service visits.');
        if (event.nextDate && !event.nextDateSource?.trim()) throw new ItemError('Record who supplied the next due date and its basis.');
        if (event.nextDate && (event.status !== 'completed' || event.nextDate <= event.date)) throw new ItemError('A next due date must follow completed work and be explicitly sourced.');
        if (event.sourceKind === 'document' && !event.evidenceId) throw new ItemError('Choose the supporting item evidence.');
        if (event.evidenceId) {
          const link = await Evidence.findOne({ where: { id: event.evidenceId, item_id: item.id }, transaction });
          if (!link || link.match_status !== 'user_confirmed') throw new ItemError('Choose confirmed evidence for this item.');
          await items.document(user, link.user_document_id, { transaction });
        }
        const auditedEvent = { ...event, ...(event.providerContact ? { providerContact: { ...event.providerContact, confirmedBy: id(user), confirmedAt: now().toISOString() } } : {}) };
        const nextHistory = [...history, { ...auditedEvent, recordedAt: new Date().toISOString(), recordedBy: id(user) }];
        if (nextHistory.length > 200) throw new ItemError('This item has reached its history limit.');
        const nextRecord = { ...item.record, history: nextHistory };
        const { manufacturerManualLink, deviceJourney, devicePilotObservation, ...editableRecord } = nextRecord;
        validate(record, editableRecord);
        await item.update({ record: nextRecord, version: item.version + 1 }, { transaction });
        // Exactly one reminder per physical item; later completed visits replace its basis.
        const newerCompletion = currentVisits(history).some(row => row.status === 'completed' && row.type === 'service' && row.date > event.date);
        if (event.status === 'completed' && event.type === 'service' && !newerCompletion) {
          const key = `item:${home}:${item.id}:service_due`;
          const values = { due_date: event.nextDate, source_type: 'system', source_model: 'HomeItem', source_id: item.id, metadata: { itemId: item.id, visitId: event.visitId, eventId: event.eventId, source: event.source, nextDateSource: event.nextDateSource }, status: 'open', completed_at: null, dismissed_at: null, not_relevant_at: null, title: `Service due: ${item.record.name}`.slice(0, 180), task_type: 'service_due', assigned_user_id: id(user), status_updated_by_user_id: id(user), status_updated_at: new Date() };
          const existing = await Task.findOne({ where: { generation_key: key, property_id: id(home) }, transaction, lock: transaction.LOCK.UPDATE });
          if (existing && !event.nextDate) {
            if (existing.status === 'open') {
              const priorBasis = { dueDate: existing.due_date, ...existing.metadata };
              await existing.update({ status: 'completed', completed_at: new Date(), status_updated_by_user_id: id(user), status_updated_at: new Date() }, { transaction });
              await TaskEvent.create({ property_task_id: existing.id, property_id: id(home), user_id: id(user), from_status: 'open', to_status: 'completed', reason: 'service completed; next due date unknown', metadata: { priorBasis, completedByEventId: event.eventId, visitId: event.visitId } }, { transaction });
            }
          } else if (existing) {
            const oldStatus = existing.status;
            const priorBasis = { dueDate: existing.due_date, ...existing.metadata };
            await existing.update(values, { transaction });
            await TaskEvent.create({ property_task_id: existing.id, property_id: id(home), user_id: id(user), from_status: oldStatus, to_status: 'open', reason: 'next service explicitly recorded', metadata: { priorBasis, ...values.metadata, dueDate: event.nextDate } }, { transaction });
          } else if (event.nextDate) {
            const task = await Task.create({ ...values, property_id: id(home), generation_key: key, generated_at: new Date() }, { transaction });
            await TaskEvent.create({ property_task_id: task.id, property_id: id(home), user_id: id(user), from_status: null, to_status: 'open', reason: 'next service explicitly recorded', metadata: { ...values.metadata, dueDate: event.nextDate } }, { transaction });
          }
        }
        return { id: item.id, version: item.version, record: withoutDeviceProof(nextRecord) };
      });
    }
  };
};
module.exports.currentVisits = currentVisits;
