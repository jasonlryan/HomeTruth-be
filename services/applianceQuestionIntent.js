// Bounded product handoff; ordinary property and document questions stay in Ask.
const kinds = [
  ['washer', /\b(?:washers?|washing machines?)\b/i],
  ['dishwasher', /\bdishwashers?\b/i], ['oven', /\bovens?\b/i],
  ['dryer', /\b(?:tumble dryers?|dryers?)\b/i], ['fridge', /\b(?:fridges?|refrigerators?|freezers?)\b/i],
];
const kindFor = text => kinds.find(([,pattern]) => pattern.test(text || ''))?.[0] || null;
function isApplianceQuestion(text, scoped = false) {
  return typeof text === 'string' && (scoped || Boolean(kindFor(text))) &&
    /\b(?:how|which|what|can i|should i)\b/i.test(text) &&
    /\b(?:use|using|work|works|operate|operating|clean|cleaning|programme|program|setting|settings|cycle|cycles|filter|drawer|detergent|temperature|spin|start|reset)\b/i.test(text) &&
    !/\b(?:buy|cost|price|insurance|mortgage|warranty|manual transmission)\b/i.test(text);
}
const withoutApplianceKind = text => kinds.reduce((value,[,pattern])=>value.replace(pattern,' '),String(text || ''));
module.exports = { kindFor, isApplianceQuestion, withoutApplianceKind };
