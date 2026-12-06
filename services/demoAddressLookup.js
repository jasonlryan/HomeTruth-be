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
    const text = normalize(`${row.address} ${row.postcode}`);
    if (unit) {
      const candidateUnit = normalize(row.address).match(/(?:^| )(?:flat|unit|apartment) ([a-z0-9]+)(?: |$)/);
      if (!unit[1] || !candidateUnit || candidateUnit[1] !== unit[1]) return false;
    }
    const postcode = normalize(row.postcode).replace(/ /g, '');
    return remainingTerms.every(term => text.split(' ').some(word => (/^\d+[a-z]?$/.test(term) ? word === term : word.startsWith(term))) || postcode.startsWith(term)) ||
      normalize(row.postcode).replace(/ /g, '').startsWith(compact);
  });
  return { matches: matches.slice(0, LIMIT), truncated: matches.length > LIMIT };
}
module.exports = { lookupAddresses };
