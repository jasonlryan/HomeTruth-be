"use strict";

// Synthetic address projection only: never resolve these IDs as property access.
const fixture = require('../scripts/investor-demo/fixtures/brighton-addresses.json');
const addresses = Object.freeze([
  ...fixture.map(({ id, address, postcode }) => Object.freeze({ id: `demo-brighton:${id}`, address, postcode })),
  ...[1, 2].map(flat => Object.freeze({ id: `demo-brighton:sibling-flat-${flat}`, address: `Flat ${flat}, 10 Demo Crescent, Brighton`, postcode: 'BN1 1ZZ' })),
]);
const LIMIT = 20;
function normalize(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function lookupAddresses(query) {
  if (query === undefined) return { matches: [], truncated: false };
  if (typeof query !== 'string' || query.length > 160) {
    throw Object.assign(new Error('q must be a string of at most 160 characters'), { status: 400 });
  }
  const normalized = normalize(query);
  if (normalized.replace(/ /g, '').length < 3) return { matches: [], truncated: false };
  const terms = normalized.split(' ');
  const compact = normalized.replace(/ /g, '');
  // Unit numbers have a role: a requested flat must never match a house number.
  const unit = normalized.match(/(?:^| )(?:flat|unit|apartment)(?: ([a-z0-9]+))?(?: |$)/);
  const remainingTerms = unit ? normalize(normalized.replace(unit[0], ' ')).split(' ').filter(Boolean) : terms;
  const matches = addresses.filter(row => {
    const address = normalize(row.address);
    const candidateUnit = address.match(/(?:^| )(?:flat|unit|apartment) ([a-z0-9]+)(?: |$)/);
    if (unit && (!unit[1] || !candidateUnit || candidateUnit[1] !== unit[1])) return false;
    // Consume the candidate unit too; it cannot satisfy a requested building number.
    const building = candidateUnit ? address.replace(candidateUnit[0], ' ') : address;
    const addressWords = normalize(building).split(' ');
    const postcodeWords = normalize(row.postcode).split(' ');
    const postcode = postcodeWords.join('');
    return remainingTerms.every(term => {
      if (/^\d+[a-z]?$/.test(term)) return addressWords.includes(term);
      return addressWords.some(word => word.startsWith(term)) ||
        postcodeWords.some(word => word.startsWith(term)) || postcode.startsWith(term);
    }) || postcode.startsWith(compact);
  });
  return { matches: matches.slice(0, LIMIT), truncated: matches.length > LIMIT };
}
module.exports = { lookupAddresses };
