// Private chat scope is persisted separately from UI actions. Legacy actions are
// read as a fallback; every scope is reauthorised by the controller before use.
function propertyForRow(row) {
  return row.property_id || row.action?.propertyId || row.action?.homeId || null;
}

function resolve(requested, history) {
  const latest = [...history].reverse().find(row => propertyForRow(row));
  const propertyId = requested || (latest && propertyForRow(latest)) || null;
  return {
    propertyId,
    history: history.filter(row => String(propertyForRow(row) || '') === String(propertyId || '')),
  };
}

function isPrivate(message, propertyId, history = []) {
  // search_web is a provider preference, not consent to disclose private text.
  // With no explicit disclosure flow, keep private requests on local retrieval.
  return Boolean(propertyId || history.some(propertyForRow) ||
    /\b(?:my|our)\b|\b(?:this|the) (?:house|home|property|survey|appliance|address|document)\b|\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(message));
}

function isHomeQuestion(message) {
  return /\b(?:my|our|this|the) (?:house|home|property|roof|boiler|washing machine|washer|appliance|heating|electrics|walls?|windows?|drains?|garden)\b/i.test(message);
}

async function homeChoices(userId) {
  const {PropertyPerson, Property, PropertyAddress} = require('../models');
  const hasCurrentReadPermission = require('./propertyReadPermission');
  const relationships = await PropertyPerson.findAll({where:{user_id:userId,relationship_status:'active'}});
  const ids = [...new Set(relationships.filter(row => hasCurrentReadPermission(row)).map(row => row.property_id))];
  if (!ids.length) return [];
  const properties = await Property.findAll({where:{id:ids,lifecycle_status:['active','unverified']}});
  return Promise.all(properties.map(async home => {
    const address = await PropertyAddress.findOne({where:{property_id:home.id,is_current:true}});
    const label = [address?.address_line_1,address?.postcode].filter(Boolean).join(', ') || `Home ${home.id}`;
    return {id:home.id,label};
  }));
}

function externalQuery(message, propertyId, history) {
  if (isPrivate(message, propertyId, history)) return null;
  // The external search provider receives only fixed, non-identifying topics.
  // Unrecognised questions require a future explicit disclosure flow.
  const topics = [
    [/\bstamp duty\b/i, 'UK stamp duty homebuyer guidance'],
    [/\bconveyancing\b/i, 'UK conveyancing homebuyer guidance'],
    [/\bmortgages?\b/i, 'UK mortgage homebuyer guidance'],
    [/\b(?:building|homebuyer|structural) surveys?\b/i, 'UK homebuyer building survey guidance'],
    [/\bfirst.time buyer\b/i, 'UK first time buyer guidance'],
    [/\b(?:buying|selling) (?:a |the )?(?:house|home|property)\b/i, 'UK buying and selling a home guidance'],
  ];
  return topics.find(([pattern]) => pattern.test(message))?.[1] || null;
}

module.exports = {propertyForRow, resolve, isPrivate, externalQuery, isHomeQuestion, homeChoices};
