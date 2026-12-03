const { EvidenceSource, PropertyDocument, PropertyFact, PropertyAddress, UserDocument } = require('../models');
const { Op } = require('sequelize');

// A property relationship authorises the subject, not its uploader's private
// sources. Reuse this request-scoped policy in first-party readers.
module.exports = function propertyContextSourceAccess(userId, propertyId, options = {}) {
  const cache = new Map();
  let HomeItem;
  let HomeItemEvidence;
  const recordsFor = model => {
    if (!cache.has(model)) cache.set(model, new Map());
    return cache.get(model);
  };
  const lookup = (model, id) => recordsFor(model).get(id) || null;
  async function fetch(model, ids, where, attributes) {
    const records = recordsFor(model);
    const missing = [...new Set(ids.filter(id => id && !records.has(id)))];
    if (!missing.length) return;
    const found = await model.findAll({ where: { ...where, id: { [Op.in]: missing } }, attributes, transaction: options.transaction });
    missing.forEach(id => records.set(id, null));
    found.forEach(record => records.set(record.id, record));
  }
  const taskModel = record => record.source_model || ({ property: 'Property', property_fact: 'PropertyFact', property_document: 'PropertyDocument', evidence_source: 'EvidenceSource' })[record.source_type];

  // Resolve each page's dependency layers in batches. Cache only this request;
  // every subsequent domain read consults authoritative rows again.
  async function prepare(records, kind) {
    const tasks = kind === 'task' ? records : [];
    if (tasks.some(task => taskModel(task) === 'HomeItem')) {
      HomeItem ||= require('../models/homeItem');
      HomeItemEvidence ||= require('../models/homeItemEvidence');
    }
    const referenced = name => tasks.filter(task => taskModel(task) === name).map(task => task.source_id);
    await Promise.all([
      fetch(PropertyFact, referenced('PropertyFact'), { property_id: propertyId }, ['id', 'property_id', 'is_current', 'evidence_source_id', 'created_from']),
      ...(HomeItem ? [fetch(HomeItem, referenced('HomeItem'), { property_id: propertyId }, ['id', 'property_id', 'record', 'archived'])] : []),
      fetch(PropertyAddress, referenced('PropertyAddress'), { property_id: propertyId, is_current: true }, ['id']),
    ]);
    const facts = kind === 'fact' ? records : referenced('PropertyFact').map(id => lookup(PropertyFact, id)).filter(Boolean);
    const evidenceIds = [...facts.map(fact => fact.evidence_source_id), ...referenced('EvidenceSource'), ...(kind === 'evidence' ? records.map(record => record.id) : [])];
    await fetch(EvidenceSource, evidenceIds, { property_id: propertyId }, ['id', 'property_id', 'property_document_id', 'user_document_id', 'source_type', 'source_name']);
    const sources = evidenceIds.map(id => lookup(EvidenceSource, id)).filter(Boolean);
    const linkIds = [...sources.map(source => source.property_document_id), ...referenced('PropertyDocument'), ...(kind === 'link' ? records.map(record => record.id) : [])];
    await fetch(PropertyDocument, linkIds, { property_id: propertyId, is_active: true }, ['id', 'user_document_id']);
    const itemEvents = HomeItem ? referenced('HomeItem').flatMap(id => lookup(HomeItem, id)?.record?.history || []) : [];
    if (HomeItemEvidence) await fetch(HomeItemEvidence, itemEvents.map(event => event.evidenceId), {}, ['id', 'item_id', 'user_document_id', 'match_status']);
    const documentIds = [...linkIds.map(id => lookup(PropertyDocument, id)?.user_document_id),
      ...itemEvents.map(event => HomeItemEvidence && lookup(HomeItemEvidence, event.evidenceId)?.user_document_id)];
    await fetch(UserDocument, documentIds, { user_id: userId, is_active: true }, ['id']);
  }

  async function canReadLink(id, expectedDocumentId) {
    const record = lookup(PropertyDocument, id);
    if (!record || (expectedDocumentId && record.user_document_id !== expectedDocumentId)) return false;
    return Boolean(lookup(UserDocument, record.user_document_id));
  }

  async function evidence(id) {
    const source = lookup(EvidenceSource, id);
    if (!source) return null;
    if (source.property_document_id) {
      return await canReadLink(source.property_document_id, source.user_document_id) ? source : null;
    }
    // SET NULL on deletion erases the original association. A replacement link
    // to the same upload must not resurrect an old private-derived value.
    if (source.user_document_id || ['user_document', 'ai_extraction'].includes(source.source_type)) return null;
    return source;
  }

  async function fact(record) {
    if (!record || record.property_id !== propertyId || !record.is_current) return false;
    if (record.evidence_source_id) return Boolean(await evidence(record.evidence_source_id));
    // Extraction without surviving provenance is ambiguous, even if a FK was
    // cleared. Explicit manual/system facts remain property records.
    return !['ocr', 'ai'].includes(record.created_from);
  }

  function itemBasis(record, basis) {
    const item = HomeItem && lookup(HomeItem, record.source_id);
    if (!item || !basis?.eventId || basis.itemId && basis.itemId !== item.id) return false;
    const event = item.record?.history?.find(event => event.eventId === basis.eventId);
    if (!event || event.status !== 'completed' || event.type !== 'service' || event.visitId !== basis.visitId) return false;
    if (event.evidenceId) {
      const evidence = lookup(HomeItemEvidence, event.evidenceId);
      return Boolean(evidence && evidence.item_id === item.id && evidence.match_status === 'user_confirmed' && lookup(UserDocument, evidence.user_document_id));
    }
    return event.sourceKind === 'owner_declaration';
  }

  async function task(record) {
    if (record.property_id !== propertyId) return false;
    const model = taskModel(record);
    if (!model) return !record.source_id && ['manual', 'rule', 'system'].includes(record.source_type);
    if (!record.source_id) return false;
    if (model === 'EvidenceSource') return Boolean(await evidence(record.source_id));
    if (model === 'PropertyDocument') return canReadLink(record.source_id, record.metadata?.documentId);
    if (model === 'PropertyFact') return fact(lookup(PropertyFact, record.source_id));
    if (model === 'HomeItem') return itemBasis(record, record.metadata);
    if (model === 'Property') return record.source_id === propertyId;
    if (model === 'PropertyAddress') return Boolean(lookup(PropertyAddress, record.source_id));
    return false;
  }

  return { fact, task, evidence, prepare, itemBasis, link: record => canReadLink(record.id, record.user_document_id) };
};
