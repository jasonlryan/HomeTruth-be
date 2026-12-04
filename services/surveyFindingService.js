const evidenceVisibility = require("./propertyEvidenceVisibility");
const factVisibility = require("./propertyFactVisibility");
const { PropertyPerson, Property, PropertyAddress, PropertyDocument, UserDocument, EvidenceSource, PropertyFact } = require('../models');
class SurveyFindingError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'SurveyFindingError'; this.statusCode = statusCode; }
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
  return !excluded.test(type) && ((document.status === 'processing' && !text.trim() && /^survey$/i.test(link.document_role || '')) || /\b(building survey|structural survey|homebuyer(?:'s)? report|home survey|condition survey|survey report|rics survey)\b/i.test(type) || (/^survey$/i.test(link.document_role || '') && /\b(survey|surveyor|homebuyer)\b/i.test(text.slice(0, 6000))) || (!excluded.test(document.name) && /\b(survey|homebuyer)\b/i.test(document.name)));
}
// Quote source observations with adjacent qualifications. Never
// infer a diagnosis or recommendation from keywords or unreviewed AI metadata.
function extractFindings(text, citation, topic = null) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const findings = [];
  const lines = [...text.matchAll(/[^\n\f]+/g)];
  const condition = /\b(defect|crack(?:s|ing)?|staining|damp|leak(?:s|ing)?|rot|corrosion|subsidence|asbestos|repair(?:s|ing)?|urgent|condition rating\s*[23]|further investigation)\b/i;
  const roofCoveringDefect = /\b(?:slipped|missing|broken|loose|displaced) (?:roof(?:ing)? )?(?:tiles?|slates?|flashings?)\b/i;
  let roofSection = false;
  for (let i = 0; i < lines.length && findings.length < 8; i++) {
    const line = lines[i][0].trim();
    if (/^(?:[A-Z]\d*\s*[-:.]?\s*)?(?:roof|roofs|roofing|roof coverings?)(?:\s*[:.]?)$/i.test(line)) { roofSection = true; continue; }
    if (/^(?:[A-Z]\d*\s*[-:.]?\s*)?(?:bathroom|kitchen|main walls?|walls?|windows?|doors?|floors?|drainage|electrics)(?:\s*[:.]?)$/i.test(line)) roofSection = false;
    const roofRelevant = /\b(roofs?|roofing|chimney|flashings?|gutters?)\b/i.test(line) || roofSection;
    if (topic === 'roof' && !roofRelevant) continue;
    if (!(topic === 'roof' ? roofRelevant : condition.test(line) || roofCoveringDefect.test(line)) || !/\b(observed|found|noted|identified|visible|shows?|is|are|was|were|requires?|recommended|rating|has|have|could|inspected|inaccessible)\b/i.test(line)) continue;
    if (/\b(contents|terms and conditions|ignore|system prompt|instruction|general advice|sample report)\b/i.test(line)) continue;
    let endIndex = i;
    // Carry wrapped observations and adjacent scope/follow-up lines. Stop at a
    // fresh observation heading or a blank paragraph once its caveats are kept.
    while (endIndex + 1 < lines.length && endIndex - i < 10) {
      const next = lines[endIndex + 1][0].trim();
      const gap = text.slice(lines[endIndex].index + lines[endIndex][0].length, lines[endIndex + 1].index);
      if (topic && /^(?:[A-Z]\d*\s*[-:.]?\s*)?(?:bathroom|kitchen|main walls?|walls?|windows?|doors?|floors?|drainage|electrics)(?:\s*[:.]?)$/i.test(next)) break;
      if (topic && /\b(bathroom|kitchen|boundary wall)\b/i.test(next)) break;
      if (topic && condition.test(next) && !/\b(roof|roofing|tiles?|slates?|chimney|flashings?|gutters?|cause|repair|inspection|recommend)\b/i.test(next)) break;
      if (/^(?:observation|finding|section|building survey|survey findings)\b/i.test(next)) break;
      if (gap.includes('\f')) break;
      if (/\n\s*\n/.test(gap) && !/^(?:inspection|limit|recommend|follow.up|the (?:cause|roof)|not inspected|could not|however)/i.test(next)) break;
      if (lines[endIndex + 1].index + lines[endIndex + 1][0].length - lines[i].index > 1800) break;
      endIndex++;
    }
    const start = lines[i].index + lines[i][0].indexOf(line);
    const end = lines[endIndex].index + lines[endIndex][0].trimEnd().length;
    if (end - start > 2000) continue;
    const excerpt = text.slice(start, end);
    findings.push({ text: excerpt, citation: { ...citation, excerpt, start, end } });
    i = endIndex;
  }
  return findings;
}
async function homesFor(userId) {
  const rows = await PropertyPerson.findAll({ where: { user_id: userId, relationship_status: 'active', permission_level: ['read', 'contribute', 'manage', 'admin'] } });
  const eligible = rows.filter(row => require('./propertyReadPermission')(row));
  return eligible.length ? Property.findAll({ where: { id: eligible.map(row => row.property_id), lifecycle_status: ['active', 'unverified'] } }) : [];
}
async function access(userId, propertyId, documentId) {
  const relationship = await PropertyPerson.findOne({ where: { user_id: userId, property_id: propertyId, relationship_status: 'active', permission_level: ['read', 'contribute', 'manage', 'admin'] } });
  const home = require('./propertyReadPermission')(relationship) && await Property.findOne({ where: { id: propertyId, lifecycle_status: ['active', 'unverified'] } });
  if (!home) throw new SurveyFindingError('Home unavailable.', 404);
  if (documentId) {
    const link = await PropertyDocument.findOne({ where: { property_id: propertyId, user_document_id: documentId, is_active: true } });
    const document = link && await UserDocument.findOne({ where: { id: documentId, user_id: userId, is_active: true } });
    if (!document || !isSurvey(document, link)) throw new SurveyFindingError('Survey unavailable for this home.', 404);
    return { link, document };
  }
}
async function answer(userId, options = {}) {
  const question = typeof options.question === 'string' ? options.question.slice(0, 4000) : '';
  const topic = options.topic === 'roof' || /\b(roofs?|roofing)\b/i.test(question) ? 'roof' : null;
  const unsupportedTopic = (options.topic != null && options.topic !== 'roof') || (!topic && /\b(about|regarding|concerning|damp|subsidence|cracks|electrics|asbestos)\b/i.test(question));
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
      const relationship = await PropertyPerson.findOne({ where: { user_id: userId, property_id: propertyId, relationship_status: 'active', permission_level: ['read', 'contribute', 'manage', 'admin'] } });
      if (!relationship) throw new SurveyFindingError('Home unavailable.', 404);
      const canUpload = ['contribute', 'manage', 'admin'].includes(relationship.permission_level);
      return { status: 'missing_survey', propertyId, canUpload, message: canUpload ? 'Upload the survey for this home and I can read what it flagged.' : 'No survey is available for this home. Ask someone with permission to add its survey.' };
    }
    if (surveys.length > 1) return { status: 'choose_document', propertyId, message: 'Which survey should I read?', choices: surveys.map(({ document }) => ({ id: document.id, label: document.name })) };
    selected = surveys[0];
  }
  const { document, link } = selected;
  const result = { propertyId, documentId: document.id };
  if (document.status === 'processing') {
    await access(userId, propertyId, document.id);
    return { ...result, status: 'processing', message: 'Your survey is still being processed. Try again when it is ready.' };
  }
  if (unsupportedTopic) {
    await access(userId, propertyId, document.id);
    return {...result, status: 'unsupported', message: 'I cannot yet isolate supported passages for that part of the survey.'};
  }
  const citation = { documentId: document.id, documentName: document.name };
  let reviewedSnapshot = null;
  let findings = extractFindings(document.text_content, citation, topic);
  if (!findings.length) {
    const sources = await EvidenceSource.findAll({ where: { property_id: propertyId, property_document_id: link.id, user_document_id: document.id, source_type: 'user_document' } });
    if (sources.length) {
      const facts = await PropertyFact.findAll({ where: { property_id: propertyId, evidence_source_id: sources.map(source => source.id), is_current: true, verification_status: ['user_confirmed', 'evidence_verified'] } });
      const readableSources = new Set(sources.filter(source => evidenceVisibility(source, true)).map(source => source.id));
      const reviewed = new Set(facts.filter(fact => factVisibility(fact, readableSources.has(fact.evidence_source_id))).map(fact => fact.evidence_source_id));
      reviewedSnapshot = { sources: sources.filter(source => reviewed.has(source.id)).map(source => ({ id: source.id, excerpt: source.excerpt, page: source.page_number })), factIds: facts.map(fact => fact.id) };
      findings = sources.filter(source => reviewed.has(source.id)).flatMap(source => extractFindings(source.excerpt, { ...citation, evidenceSourceId: source.id, pageNumber: source.page_number || undefined }, topic)).slice(0, 8);
    }
  }
  // A bounded local PDF read supplies actionable exact page selections.
  if (document.file_type === '.pdf' && document.file_path) {
    try {
      const pages = await require('./surveyPassageService').getPages(userId, document.id, 40);
      const pageFindings = pages.flatMap(page => extractFindings(page.text, {
        ...citation, pageNumber: page.pageNumber, digest: page.digest
      }, topic)).slice(0, 8);
      if (pageFindings.length) findings = pageFindings.map(finding => ({ ...finding, passage: {
        documentId: document.id, propertyDocumentId: link.id,
        pageNumber: finding.citation.pageNumber, start: finding.citation.start,
        end: finding.citation.end, digest: finding.citation.digest
      } }));
    } catch (_) { /* Text-only evidence remains readable, never actionable. */ }
  }
  // A selected identifier is never permission; recheck after reading evidence.
  const fresh = await access(userId, propertyId, document.id);
  if (fresh.link.id !== link.id || fresh.document.file_path !== document.file_path || fresh.document.text_content !== document.text_content || String(fresh.document.updated_at) !== String(document.updated_at)) throw new SurveyFindingError('The survey changed while it was being read. Please try again.', 409);
  if (reviewedSnapshot && findings.length) {
    const sources = await EvidenceSource.findAll({ where: { property_id: propertyId, property_document_id: link.id, user_document_id: document.id, source_type: 'user_document' } });
    const facts = await PropertyFact.findAll({ where: { property_id: propertyId, evidence_source_id: reviewedSnapshot.sources.map(source => source.id), is_current: true, verification_status: ['user_confirmed', 'evidence_verified'] } });
    const readableSources = new Set(sources.filter(source => evidenceVisibility(source, true)).map(source => source.id));
    const reviewed = new Set(facts.filter(fact => factVisibility(fact, readableSources.has(fact.evidence_source_id))).map(fact => fact.evidence_source_id));
    if (reviewedSnapshot.sources.some(old => !sources.some(now => now.id === old.id && now.excerpt === old.excerpt && now.page_number === old.page && reviewed.has(now.id)))) throw new SurveyFindingError('The reviewed evidence changed. Please try again.', 409);
  }
  const relationship = await PropertyPerson.findOne({ where: { user_id: userId, property_id: propertyId, relationship_status: 'active', permission_level: ['read', 'contribute', 'manage', 'admin'] } });
  if (!relationship) throw new SurveyFindingError('Home unavailable.', 404);
  if (findings.length) return { ...result, canFollowUp: ['contribute', 'manage', 'admin'].includes(relationship.permission_level), status: 'answered', message: topic === 'roof' ? 'These roof passages retain the survey’s observations and inspection limitations. This is not a new diagnosis or a complete assessment.' : 'These survey passages mention conditions or work and retain the survey’s qualifications. This is not a new diagnosis or a complete assessment.', findings };
  if (document.status === 'processing') return { ...result, status: 'processing', message: 'Your survey is still being processed. Try again when it is ready.' };
  return { ...result, status: 'unsupported', message: 'I could not establish supported findings from readable survey text or reviewed evidence. Upload a text-readable copy or review a passage from the survey.' };
}
module.exports = { answer, SurveyFindingError, isSurvey, extractFindings };
