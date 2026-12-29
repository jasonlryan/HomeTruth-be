const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file, dependencies) {
  const module = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${fs.readFileSync(path.join(__dirname, '..', file), 'utf8')}\n})`, { console })(
    name => dependencies[name] || (name === "./propertyHouseholdAccess" ? require('../services/propertyHouseholdAccess') : name === "./propertyReadPermission" ? require("../services/propertyReadPermission") : name === "./propertyFactVisibility" ? require("../services/propertyFactVisibility") : name === "./propertyEvidenceVisibility" ? require("../services/propertyEvidenceVisibility") : require(name)), module, module.exports);
  return module.exports;
}

function fixture() {
  const rows = {
    Audience:[],
    LegacyAccess:[{relationship_id:1,property_id:10,user_id:7,relationship_version:'1',cutover_at:'2030-01-01'}],
    Property: [{ id: 10, property_type: 'house' }],
    PropertyPerson: [{ id: 1, access_revision:1, user_id: 7, property_id: 10, relationship_status: 'active', permission_level: 'read' }],
    PropertyAddress: [{ id: 2, property_id: 10, is_current: true }],
    PropertyDocument: [{ id: 20, property_id: 10, user_document_id: 30, is_active: true }],
    UserDocument: [{ id: 30, user_id: 7, is_active: true, name: 'Private survey title' }],
    EvidenceSource: [{ id: 40, property_id: 10, property_document_id: 20, user_document_id: 30, source_type: 'user_document', source_access: 'private_document', source_name: 'Private evidence name' }],
    PropertyFact: [{ id: 50, property_id: 10, is_current: true, evidence_source_id: 40, source_access: 'source_required', created_from: 'manual', fact_namespace: 'risk', fact_type: 'known_issue', display_value: 'Private roof value' }],
    PropertyTask: [{ id: 60, property_id: 10, status: 'open', source_type: 'manual', source_model: 'EvidenceSource', source_id: 40, title: 'Private roof action', recommended_action: 'Private contractor detail' }],
  };
  const inKey = Symbol('in');
  const calls = [];
  const matches = (record, where) => Object.entries(where).every(([key, value]) =>
    typeof value === 'object' && value !== null ? value[inKey].includes(record[key]) : record[key] === value);
  const models = Object.fromEntries(Object.keys(rows).map(name => [name, {
    name,
    findOne: async ({ where }) => rows[name].find(record => matches(record, where)) || null,
    findByPk: async id => rows[name].find(record => record.id === id) || null,
    findAll: async ({ where = {}, offset = 0, limit = Infinity }) => {
      calls.push({ name, where, limit });
      rows[name].forEach(record=>{record.createdAt ||= '2026-01-01';});
      return rows[name].filter(record => matches(record, where)).slice(offset, offset + limit);
    },
  }]));
  const access = load('services/propertyContextSourceAccess.js', { '../models': models, '../models/homeHandover':{LegacyAccess:models.LegacyAccess,Audience:models.Audience}, sequelize: { Op: { in: inKey } } });
  const service = load('services/unifiedRetrievalService.js', {
    '../models': models, sequelize: { Op: { in: inKey } },
    './propertyContextSourceAccess': access, './actionReview': {communication:async()=>null},
    './openaiEmbeddingService': { generateEmbedding: async () => [1] },
    './userDocumentVectorService': {}, './vectorStore': {},
  });
  const context = async (limits = {}) => service.assembleAssistantContext({ query: 'What needs attention?', userId: 7, propertyId: 10,
    includeUserDocuments: false, includeGeneralKnowledge: false, limits });
  return { rows, context, calls };
}

test('normal Ask assembly includes authorised source-derived fact and action', async () => {
  const { context } = fixture();
  const result = await context();
  assert.equal(result.scope.userDocumentScope,'none','disabled document retrieval is represented accurately');
  for (const text of ['Private roof value', 'Private roof action', 'Private evidence name', 'Private contractor detail']) assert.ok(result.contextText.includes(text));
});

test('private derived text fails closed for missing, mismatched, inactive and foreign sources', async () => {
  const cases = [
    rows => { rows.UserDocument[0].user_id = 8; }, // co-owner does not own this upload
    rows => { rows.UserDocument[0].is_active = false; },
    rows => { rows.UserDocument.length = 0; },
    rows => { rows.PropertyDocument[0].is_active = false; },
    rows => { rows.PropertyDocument.length = 0; },
    rows => { rows.PropertyDocument[0].property_id = 11; },
    rows => { rows.PropertyDocument[0].user_document_id = 31; },
    rows => { rows.EvidenceSource[0].property_id = 11; },
    rows => { rows.EvidenceSource.length = 0; },
    rows => { rows.EvidenceSource[0].property_document_id = null; },
    rows => { rows.PropertyDocument[0].is_active = false; rows.PropertyDocument.push({ ...rows.PropertyDocument[0], id: 21, is_active: true }); },
  ];
  for (const change of cases) {
    const { rows, context } = fixture(); change(rows);
    const result = await context();
    for (const text of ['Private roof value', 'Private roof action', 'Private evidence name', 'Private contractor detail']) assert.equal(result.contextText.includes(text), false, change.toString());
  }
});

test('ended and revoked membership reject before private context is returned', async () => {
  for (const status of ['ended', 'revoked']) {
    const { rows, context } = fixture(); rows.PropertyPerson[0].relationship_status = status;
    await assert.rejects(context(), { statusCode: 404 });
  }
});

test('facts and non-manual task sources use the same current source gate', async () => {
  for (const source of [
    { source_type: 'property_fact', source_model: 'PropertyFact', source_id: 50 },
    { source_type: 'property_fact', source_model: null, source_id: 50 },
    { source_type: 'property_document', source_model: 'PropertyDocument', source_id: 20, metadata: { documentId: 30 } },
    { source_type: 'evidence_source', source_model: null, source_id: 40 },
  ]) {
    const { rows, context } = fixture(); Object.assign(rows.PropertyTask[0], source);
    assert.ok((await context()).contextText.includes('Private roof action'));
    rows.PropertyDocument[0].is_active = false;
    assert.equal((await context()).contextText.includes('Private roof action'), false);
  }
});

test('original association supports legacy missing upload ID but mismatched task metadata cannot authorise', async () => {
  const { rows, context } = fixture(); rows.EvidenceSource[0].user_document_id = null;
  assert.ok((await context()).contextText.includes('Private roof value'));
  Object.assign(rows.PropertyTask[0], { source_type: 'property_document', source_model: 'PropertyDocument', source_id: 20, metadata: { documentId: 99 } });
  assert.equal((await context()).contextText.includes('Private roof action'), false);
});

test('unsourced property records and scoped manual evidence remain readable', async () => {
  const { rows, context } = fixture();
  rows.PropertyFact.push({ id: 51, property_id: 10, is_current: true, source_access: 'property_shared', created_from: 'manual', display_value: 'Home construction year' });
  rows.PropertyTask.push({ id: 61, property_id: 10, status: 'open', source_type: 'rule', title: 'Add property details' });
  Object.assign(rows.EvidenceSource[0], { property_document_id: null, user_document_id: null, source_type: 'manual', source_access: 'property_reference' });
  const result = await context();
  for (const text of ['Home construction year', 'Add property details', 'Private roof value']) assert.ok(result.contextText.includes(text));
});

test('orphaned extraction and ambiguous task sources do not become unsourced public records', async () => {
  const { rows, context } = fixture();
  Object.assign(rows.PropertyFact[0], { evidence_source_id: null, created_from: 'ai' });
  Object.assign(rows.PropertyTask[0], { source_model: 'UnknownSource', source_id: 40 });
  const result = await context();
  assert.equal(result.contextText.includes('Private roof value'), false);
  assert.equal(result.contextText.includes('Private roof action'), false);
});

test('inaccessible rows do not consume fact and action context limits', async () => {
  const { rows, context } = fixture(); rows.PropertyDocument[0].is_active = false;
  rows.PropertyFact = Array.from({ length: 30 }, (_, i) => ({ ...rows.PropertyFact[0], id: 100 + i }));
  rows.PropertyTask = Array.from({ length: 30 }, (_, i) => ({ ...rows.PropertyTask[0], id: 200 + i }));
  rows.PropertyFact.push({ id: 500, property_id: 10, is_current: true, source_access: 'property_shared', created_from: 'manual', display_value: 'Readable later fact' });
  rows.PropertyTask.push({ id: 600, property_id: 10, status: 'open', source_type: 'system', title: 'Readable later action' });
  const result = await context({ propertyFacts: 1, propertyTasks: 1 });
  assert.ok(result.contextText.includes('Readable later fact'));
  assert.ok(result.contextText.includes('Readable later action'));
});

test('distinct private sources resolve in bounded dependency batches rather than per-record reads', async () => {
  const { rows, context, calls } = fixture();
  rows.PropertyTask = [];
  for (let i = 1; i < 12; i++) {
    rows.PropertyFact.push({ ...rows.PropertyFact[0], id: 50 + i, evidence_source_id: 40 + i });
    rows.EvidenceSource.push({ ...rows.EvidenceSource[0], id: 40 + i, property_document_id: 20 + i, user_document_id: 30 + i });
    rows.PropertyDocument.push({ ...rows.PropertyDocument[0], id: 20 + i, user_document_id: 30 + i });
    rows.UserDocument.push({ ...rows.UserDocument[0], id: 30 + i });
  }
  assert.ok((await context()).contextText.includes('Private roof value'));
  assert.equal(calls.filter(call => call.name === 'EvidenceSource').length, 1);
  assert.equal(calls.filter(call => call.name === 'PropertyDocument').length, 2); // context listing plus dependency batch
  assert.equal(calls.filter(call => call.name === 'UserDocument').length, 2);
});

test('Ask never promotes deleted manual-derived or unknown facts into shared context', async () => {
  const f=fixture();
  f.rows.PropertyTask[0]={id:60,property_id:10,status:'open',source_model:'PropertyFact',source_id:50,title:'Private roof action'};
  f.rows.PropertyFact.push({id:51,property_id:10,is_current:true,source_access:'property_shared',created_from:'manual',display_value:'Deliberately shared declaration'});
  f.rows.PropertyFact.push({id:52,property_id:10,is_current:true,source_access:'unknown',created_from:'manual',display_value:'Ambiguous secret'});
  assert.ok((await f.context()).contextText.includes('Private roof value'));
  f.rows.PropertyFact[0].evidence_source_id=null;
  f.rows.EvidenceSource.splice(0);
  for(let retry=0;retry<2;retry++) {
    const answer=await f.context();
    assert.ok(answer.contextText.includes('Deliberately shared declaration'));
    for(const value of ['Private roof value','Private roof action','Ambiguous secret']) assert.equal(answer.contextText.includes(value),false);
  }
});
