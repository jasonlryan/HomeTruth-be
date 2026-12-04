const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function fixture(overrides = {}) {
  const doc = { id: 9, user_id: 1, name: 'Building survey.pdf', doc_type: 'Building survey', status: 'ready', text_content: 'Observation\nStaining was visible on the rear brickwork below a gutter joint.\nInspection limit\nThe cause of staining was not established.\nRecommended follow-up\nA contractor inspection is recommended.', is_active: true };
  const calls = [];
  const models = {};
  for (const name of ['PropertyPerson', 'Property', 'PropertyAddress', 'PropertyDocument', 'UserDocument', 'EvidenceSource', 'PropertyFact']) models[name] = {
    findOne: async query => { calls.push([name, query]); return name === 'UserDocument' ? doc : { id: name === 'PropertyDocument' ? 4 : 2, property_id: 2, relationship_status:'active',permission_level:'read' }; },
    findAll: async query => { calls.push([name, query]); return name === 'PropertyPerson' ? [{ property_id: 2,relationship_status:'active',permission_level:'read' }] : name === 'Property' ? [{ id: 2 }] : name === 'PropertyDocument' ? [{ id: 4, property_id: 2, user_document_id: 9 }] : name === 'UserDocument' ? [doc] : []; }
  };
  for (const [name, methods] of Object.entries(overrides)) if (models[name]) Object.assign(models[name], methods);
  const sandbox = { module: { exports: {} }, require: name => { if(name === './propertyEvidenceVisibility') return require('../services/propertyEvidenceVisibility'); if(name === './propertyFactVisibility') return require('../services/propertyFactVisibility'); if(name === './propertyReadPermission') return require('../services/propertyReadPermission'); if (name === './surveyPassageService') return overrides.passage; assert.equal(name, '../models'); return models; } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../services/surveyFindingService'), 'utf8'), sandbox);
  return { service: sandbox.module.exports, calls, doc, models };
}
test('quotes real survey observations and keeps limits and recommendations with citations', async () => {
  const { service, doc, calls } = fixture();
  const result = await service.answer(1, { propertyId: 2 });
  assert.equal(result.status, 'answered');
  assert.equal(result.findings[0].text, doc.text_content.slice('Observation\n'.length));
  assert.equal(result.findings[0].citation.excerpt, doc.text_content.slice('Observation\n'.length));
  assert.equal(result.findings[0].citation.documentId, 9);
  assert.ok(calls.some(([model, query]) => model === 'UserDocument' && query.where.user_id === 1));
});
test('survey access rejects future and expired active relationships',async()=>{
  for(const dates of [{start_date:'2999-01-01'},{end_date:'2000-01-01'}]) {
    const relationship={property_id:2,relationship_status:'active',permission_level:'read',...dates};
    const f=fixture({PropertyPerson:{findOne:async()=>relationship,findAll:async()=>[relationship]}});
    await assert.rejects(f.service.answer(1,{propertyId:2}),error=>error.statusCode===404);
    const unselected=await f.service.answer(1,{});
    assert.equal(unselected.status,'choose_property');
    assert.deepEqual(Array.from(unselected.choices),[]);
  }
});
test('supports an ordinary boundary wall observation with an uninspected roof limitation', () => {
  const { service } = fixture();
  const text = 'Building survey: 30 Synthetic Close\nSurvey findings and observations\nThe front boundary wall has a visible diagonal crack.\nThe roof was not inspected.';
  assert.equal(service.extractFindings(text, {}).at(0).text, text.slice(text.indexOf('The front')));
});
test('general findings quote observed slipped tiles together with inspection and cause limitations',async()=>{
  const f=fixture();
  f.doc.text_content='\n\nSynthetic Building Survey\nSurvey inspection: Slipped roof tiles were observed. The loft was inaccessible. \nThe cause of the roof defect could not be established.';
  const result=await f.service.answer(1,{propertyId:2,question:'What did my survey flag?'});
  assert.equal(result.status,'answered');assert.equal(result.findings.length,1);
  const finding=result.findings[0];
  assert.equal(finding.text,f.doc.text_content.slice(f.doc.text_content.indexOf('Survey inspection:')));
  assert.equal(finding.citation.documentId,9);
  assert.equal(finding.citation.excerpt,finding.text);
  assert.equal(f.doc.text_content.slice(finding.citation.start,finding.citation.end),finding.text);
  assert.equal(f.service.extractFindings('Survey notes\nRoof tiles were present.\nThe loft was inaccessible.',{}).length,0,'ordinary roof description is not a general defect finding');
});
test('reports genuine absence and does not treat survey category as classification', async () => {
  const { service, doc } = fixture(); doc.name = 'Electrical certificate.pdf'; doc.doc_type = 'Certificate'; doc.category = 'surveys_reports';
  assert.equal((await service.answer(1, { propertyId: 2 })).status, 'missing_survey');
});
test('misleading survey filename or role does not turn an invoice into a survey', () => {
  const { service } = fixture();
  assert.equal(service.isSurvey({ name: 'survey.pdf', text_content: 'Invoice number 123. Invoice total £200.', doc_type: 'Building survey' }, { document_role: 'survey' }), false);
});
test('multiple homes and surveys ask for selection before reading findings', async () => {
  const { service } = fixture({ Property: { findAll: async () => [{id:2},{id:3}] } });
  assert.equal((await service.answer(1)).status, 'choose_property');
  const f = fixture({ UserDocument: { findAll: async () => [{ id: 9, name: 'Survey A.pdf' }, { id: 10, name: 'Survey B.pdf' }] }, PropertyDocument: { findAll: async () => [{id:4,user_document_id:9},{id:5,user_document_id:10}] } });
  assert.equal((await f.service.answer(1, { propertyId: 2 })).status, 'choose_document');
});
test('processing and unreadable evidence are distinct; AI analysis is not evidence', async () => {
  const { service, doc } = fixture(); doc.text_content = ''; doc.ai_analysis = { findings: ['Roof collapsed'] }; doc.status = 'processing';
  assert.equal((await service.answer(1, { propertyId: 2 })).status, 'processing');
  doc.status = 'ready';
  assert.equal((await service.answer(1, { propertyId: 2 })).status, 'unsupported');
});
test('rejects stale or forged scope and rechecks after reading evidence', async () => {
  const f = fixture({ PropertyPerson: { findOne: async () => null } });
  await assert.rejects(f.service.answer(1, { propertyId: 2 }), error => error.statusCode === 404);
  const g = fixture(); let checks = 0;
  g.models.UserDocument.findOne = async () => ++checks === 1 ? g.doc : null;
  await assert.rejects(g.service.answer(1, { propertyId: 2, documentId: 9 }), error => error.statusCode === 404);
  await assert.rejects(g.service.answer(1, { propertyId: '2x' }));
});
test('reviewed evidence fallback uses linked source excerpts, not fact display values', async () => {
  const f = fixture({ EvidenceSource: { findAll: async () => [{ id: 7, property_document_id:4, user_document_id:9, source_access:'private_document', excerpt: 'The roof has a visible crack and requires repair.', page_number: 3 }] }, PropertyFact: { findAll: async () => [{ evidence_source_id: 7, source_access: 'source_required', display_value: 'Made up diagnosis' }] } });
  f.doc.text_content = '';
  const result = await f.service.answer(1, { propertyId: 2 });
  assert.equal(result.status, 'answered'); assert.equal(result.findings[0].citation.evidenceSourceId, 7); assert.equal(result.findings[0].citation.pageNumber, 3);
  assert.ok(!JSON.stringify(result).includes('Made up'));
});

test('read permission is scoped in SQL for all active relationship types', async () => {
 const f=fixture(); await f.service.answer(1,{propertyId:2});
 const query=f.calls.find(([name])=>name==='PropertyPerson')[1];
 assert.equal(query.where.relationship_type,undefined);
 assert.ok(query.where.permission_level.includes('read'));
});
test('handles a long line-wrapped report without returning its masthead',()=>{
 const {service}=fixture(); const text='Building survey\n'+('Administrative metadata\n'.repeat(150))+'Observation\nThe front wall has a visible crack.\nInspection limit\nThe foundations were not inspected.';
 const finding=service.extractFindings(text,{}).at(0);
 assert.ok(finding.text.startsWith('The front wall'));
 assert.ok(finding.text.includes('not inspected'));
 assert.equal(text.slice(finding.citation.start,finding.citation.end),finding.text);
});
test('rejects evidence changed during the final access recheck',async()=>{
 const f=fixture(); let reads=0;
 f.models.UserDocument.findOne=async()=>({...f.doc,text_content:++reads===1?f.doc.text_content:'Changed survey'});
 await assert.rejects(f.service.answer(1,{propertyId:2,documentId:9}),e=>e.statusCode===409&&e.name==='SurveyFindingError');
});

test('processing wins over partial readable findings',async()=>{
 const f=fixture(); f.doc.status='processing';
 const result=await f.service.answer(1,{propertyId:2});
 assert.equal(result.status,'processing'); assert.equal(result.findings,undefined);
});
test('explicit survey upload role recognises pending text but rejects readable nonsurvey',async()=>{
 const f=fixture({PropertyDocument:{findAll:async()=>[{id:4,user_document_id:9,document_role:'survey'}],findOne:async()=>({id:4,document_role:'survey'})}});
 f.doc.name='upload.pdf'; f.doc.doc_type=null; f.doc.text_content=''; f.doc.status='processing';
 assert.equal((await f.service.answer(1,{propertyId:2})).status,'processing');
 f.doc.text_content='Operating guide: this is an ordinary appliance manual.';
 assert.equal((await f.service.answer(1,{propertyId:2})).status,'missing_survey');
});
test('read only missing survey response does not instruct user to upload',async()=>{
 const f=fixture({PropertyPerson:{findOne:async()=>({permission_level:'read',relationship_status:'active'})},UserDocument:{findAll:async()=>[]}});
 const result=await f.service.answer(1,{propertyId:2});
 assert.equal(result.status,'missing_survey'); assert.equal(result.canUpload,false);
 assert.ok(!result.message.startsWith('Upload'));
});

test('roof question excludes unrelated observed defects and supports explicit limitation',async()=>{
 const f=fixture();
 f.doc.text_content='Building survey\nThe front boundary wall has a visible crack.\nThe roof was not inspected.';
 const result=await f.service.answer(1,{propertyId:2,question:'What did my survey say about the roof?'});
 assert.equal(result.status,'answered');
 assert.equal(result.findings[0].text,'The roof was not inspected.');
 assert.equal(result.findings[0].passage,undefined);
 f.doc.text_content='Building survey\nThe front boundary wall has a visible crack.';
 assert.equal((await f.service.answer(1,{propertyId:2,topic:'roof'})).status,'unsupported');
});
test('roof quote carries caveats with precise verified page-two locator and contributor eligibility',async()=>{
 const text='The roof has cracked slates.\nInspection limit\nThe roof void was not accessible.\nRecommended follow-up\nA roofer inspection is recommended.';
 const f=fixture({passage:{getPages:async()=>[{pageNumber:2,text,digest:'a'.repeat(64)}]},PropertyPerson:{findOne:async()=>({permission_level:'contribute',relationship_status:'active'})}});
 f.doc.file_type='.pdf'; f.doc.file_path='/fixture.pdf';
 f.doc.text_content='Building survey\nThe wall has a visible crack.';
 const result=await f.service.answer(1,{propertyId:2,topic:'roof'});
 assert.equal(result.findings[0].text,text);
 const passage=result.findings[0].passage;
 assert.equal(passage.propertyDocumentId,4); assert.equal(passage.pageNumber,2);
 assert.equal(text.slice(passage.start,passage.end),text); assert.equal(passage.digest,'a'.repeat(64));
 assert.equal(result.canFollowUp,true);
});
test('unverified reviewed excerpt has no actionable passage and other topics stay unsupported',async()=>{
 const f=fixture({EvidenceSource:{findAll:async()=>[{id:7,property_document_id:4,user_document_id:9,source_access:'private_document',excerpt:'The roof has a visible crack.',page_number:3}]},PropertyFact:{findAll:async()=>[{evidence_source_id:7,source_access:'source_required'}]}});
 f.doc.text_content='';
 const result=await f.service.answer(1,{propertyId:2,topic:'roof'});
 assert.equal(result.status,'answered'); assert.equal(result.findings[0].passage,undefined);
 assert.equal((await f.service.answer(1,{propertyId:2,topic:'unsupported'})).status,'unsupported');
});

test('roof evidence includes slipped tiles, good condition, and scope limits but excludes bathroom tiles',()=>{
 const {service}=fixture();
 const roof='Two slipped roof tiles were visible on the rear slope.\nThe roof void was inaccessible. The underlay condition could not be established.';
 assert.equal(service.extractFindings(roof,{},'roof')[0].text,roof);
 assert.equal(service.extractFindings('The roof covering was in good condition.',{},'roof')[0].text,'The roof covering was in good condition.');
 assert.equal(service.extractFindings('The bathroom tiles were cracked.',{},'roof').length,0);
 assert.equal(service.extractFindings('Roof coverings\nTwo slipped tiles were visible.',{},'roof')[0].text,'Two slipped tiles were visible.');
});

test('roof section ends before another component and does not quote bathroom decoy as roof evidence',()=>{
 const {service}=fixture();
 const findings=service.extractFindings('Roof coverings\nThe roof was in good condition.\nE4 Main walls\nA crack was observed.\nBathroom\nThe tiles were cracked.',{},'roof');
 assert.equal(findings.length,1);assert.equal(findings[0].text,'The roof was in good condition.');
});

test('unknown legacy fact cannot certify a reviewed evidence excerpt', async () => {
  const f=fixture({EvidenceSource:{findAll:async()=>[{id:7,property_document_id:4,user_document_id:9,source_access:'private_document',excerpt:'The roof has a visible crack.',page_number:3}]},PropertyFact:{findAll:async()=>[{evidence_source_id:7,source_access:'unknown'}]}});
  f.doc.text_content='';
  const result=await f.service.answer(1,{propertyId:2});
  assert.equal(result.status,'unsupported');
  assert.equal(JSON.stringify(result).includes('visible crack'),false);
});
