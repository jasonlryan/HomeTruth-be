const { PropertyPerson, Property, PropertyAddress, PropertyDocument, UserDocument, EvidenceSource, PropertyFact } = require('../models');
class SurveyFindingError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
function id(value, name) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new SurveyFindingError(`${name} must be a positive integer`);
  return n;
}
function isSurvey(document, link) {
  const type = `${document.doc_type || ''} ${link.document_role || ''}`;
  const text = typeof document.text_content === 'string' ? document.text_content : '';
  if (text.trim() && !/\b(survey|homebuyer|surveyor|inspection limit|condition rating)\b/i.test(text.slice(0, 6000))) return false;
  if (/\b(invoice number|invoice total|quotation number|amount due|payment terms)\b/i.test(text.slice(0, 3000))) return false;
  const excluded = /\b(invoice|quotation|quote|receipt|certificate|valuation|insurance|manual)\b/i;
  return !excluded.test(type) && (/\b(building survey|structural survey|homebuyer(?:'s)? report|home survey|condition survey|survey report|rics survey)\b/i.test(type) || (/^survey$/i.test(link.document_role || '') && /\b(survey|surveyor|homebuyer)\b/i.test(text.slice(0, 6000))) || (!excluded.test(document.name) && /\b(survey|homebuyer)\b/i.test(document.name)));
}
// Quote entire paragraphs so a finding's qualifications stay attached. Never
// infer a diagnosis or recommendation from keywords or unreviewed AI metadata.
function extractFindings(text, citation) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const findings = [];
  const paragraphs = text.length <= 2200 ? /[^\f]+/g : /\S[^\f]*?(?=\n\s*\n|\f|$)/g;
  let match;
  while ((match = paragraphs.exec(text)) && findings.length < 8) {
    const excerpt = match[0].trim();
    if (excerpt.length < 35) continue;
    if (excerpt.length > 2200) continue;
    if (!/\b(defect|crack(?:s|ing)?|staining|damp|leak(?:s|ing)?|rot|corrosion|subsidence|asbestos|repair(?:s|ing)?|urgent|condition rating\s*[23]|further investigation)\b/i.test(excerpt)) continue;
    if (/\b(table of contents|terms and conditions|ignore (?:all|previous)|system prompt|instruction|general advice|sample report)\b/i.test(excerpt)) continue;
    if (!/\b(observed|found|noted|identified|visible|shows?|is|are|was|were|requires?|recommended|rating|has|have)\b/i.test(excerpt)) continue;
    const start = match.index + match[0].indexOf(excerpt);
    findings.push({ text: excerpt, citation: { ...citation, excerpt, start, end: start + excerpt.length } });
  }
  return findings;
}
async function homesFor(userId) {
  const rows = await PropertyPerson.findAll({ where: { user_id: userId, relationship_type: 'owner', relationship_status: 'active' } });
  return rows.length ? Property.findAll({ where: { id: rows.map(row => row.property_id), lifecycle_status: ['active', 'unverified'] } }) : [];
}
async function access(userId, propertyId, documentId) {
  const relationship = await PropertyPerson.findOne({ where: { user_id: userId, property_id: propertyId, relationship_type: 'owner', relationship_status: 'active' } });
  const home = relationship && await Property.findOne({ where: { id: propertyId, lifecycle_status: ['active', 'unverified'] } });
  if (!home) throw new SurveyFindingError('Home unavailable.', 404);
  if (documentId) {
    const link = await PropertyDocument.findOne({ where: { property_id: propertyId, user_document_id: documentId, is_active: true } });
    const document = link && await UserDocument.findOne({ where: { id: documentId, user_id: userId, is_active: true } });
    if (!document || !isSurvey(document, link)) throw new SurveyFindingError('Survey unavailable for this home.', 404);
    return { link, document };
  }
}
async function answer(userId, options = {}) {
  let propertyId = id(options.propertyId, 'propertyId');
  const documentId = id(options.documentId, 'documentId');
  if (!propertyId) {
    const homes = await homesFor(userId);
    if (homes.length !== 1) {
      const addresses = homes.length ? await PropertyAddress.findAll({ where: { property_id: homes.map(home => home.id), is_current: true } }) : [];
      return { status: 'choose_property', message: homes.length ? 'Which home is the survey for?' : 'Add your home before uploading its survey.', choices: homes.map(home => {
        const address = addresses.find(row => row.property_id === home.id);
        return { id: home.id, label: address ? [address.address_line_1, address.postcode].filter(Boolean).join(', ') : `Home ${home.id}` };
      }) };
    }
    propertyId = homes[0].id;
  }
  await access(userId, propertyId);
  let selected;
  if (documentId) selected = await access(userId, propertyId, documentId);
  else {
    const links = await PropertyDocument.findAll({ where: { property_id: propertyId, is_active: true } });
    const documents = links.length ? await UserDocument.findAll({ where: { id: links.map(row => row.user_document_id), user_id: userId, is_active: true } }) : [];
    const surveys = documents.map(document => ({ document, link: links.find(row => row.user_document_id === document.id) })).filter(row => isSurvey(row.document, row.link));
    await access(userId, propertyId);
    if (!surveys.length) {
      const relationship = await PropertyPerson.findOne({ where: { user_id: userId, property_id: propertyId, relationship_type: 'owner', relationship_status: 'active' } });
      if (!relationship) throw new SurveyFindingError('Home unavailable.', 404);
      return { status: 'missing_survey', propertyId, canUpload: ['contribute', 'manage', 'admin'].includes(relationship.permission_level), message: 'Upload the survey for this home and I can read what it flagged.' };
    }
    if (surveys.length > 1) return { status: 'choose_document', propertyId, message: 'Which survey should I read?', choices: surveys.map(({ document }) => ({ id: document.id, label: document.name })) };
    selected = surveys[0];
  }
  const { document, link } = selected;
  const result = { propertyId, documentId: document.id };
  const citation = { documentId: document.id, documentName: document.name };
  let findings = extractFindings(document.text_content, citation);
  if (!findings.length) {
    const sources = await EvidenceSource.findAll({ where: { property_id: propertyId, property_document_id: link.id, user_document_id: document.id, source_type: 'user_document' } });
    if (sources.length) {
      const facts = await PropertyFact.findAll({ where: { property_id: propertyId, evidence_source_id: sources.map(source => source.id), is_current: true, verification_status: ['user_confirmed', 'evidence_verified'] } });
      const reviewed = new Set(facts.map(fact => fact.evidence_source_id));
      findings = sources.filter(source => reviewed.has(source.id)).flatMap(source => extractFindings(source.excerpt, { ...citation, evidenceSourceId: source.id, pageNumber: source.page_number || undefined })).slice(0, 8);
    }
  }
  // A selected identifier is never permission; recheck after reading evidence.
  await access(userId, propertyId, document.id);
  if (findings.length) return { ...result, status: 'answered', message: 'These survey passages mention conditions or work and retain the survey’s qualifications. This is not a new diagnosis or a complete assessment.', findings };
  if (document.status === 'processing') return { ...result, status: 'processing', message: 'Your survey is still being processed. Try again when it is ready.' };
  return { ...result, status: 'unsupported', message: 'I could not establish supported findings from readable survey text or reviewed evidence. Upload a text-readable copy or review a passage from the survey.' };
}
module.exports = { answer, SurveyFindingError, isSurvey, extractFindings };
