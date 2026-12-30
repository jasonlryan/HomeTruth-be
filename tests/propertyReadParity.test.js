const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  const rows = {
    Audience:[],
    LegacyAccess:[7,8].map(user_id=>({relationship_id:user_id,property_id:10,user_id,relationship_version:'1',cutover_at:'2030-01-01'})),
    Property: [{ id: 10 }],
    PropertyPerson: [7, 8].map(user_id => ({ id: user_id, access_revision:1, user_id, property_id: 10, relationship_status: 'active', permission_level: 'contribute' })),
    PropertyAddress: [],
    PropertyDocument: [{ id: 20, property_id: 10, user_document_id: 30, is_active: true }],
    UserDocument: [{ id: 30, user_id: 7, is_active: true, name: 'Private survey' }],
    EvidenceSource: [{ id: 40, property_id: 10, property_document_id: 20, user_document_id: 30, source_type: 'user_document', source_access: 'private_document', source_name: 'Private name', excerpt: 'Private excerpt', locator: { start: 0 } }],
    PropertyFact: [
      { id: 50, property_id: 10, is_current: true, evidence_source_id: 40, source_access: 'source_required', created_from: 'manual', fact_namespace: 'risk', fact_type: 'known_issue', display_value: 'Private roof' },
      { id: 51, property_id: 10, is_current: true, source_access: 'property_shared', created_from: 'manual', fact_namespace: 'maintenance', fact_type: 'next_service_due', display_value: 'Shared service' },
    ],
    PropertyTask: [
      { id: 60, property_id: 10, source_model: 'PropertyFact', source_type: 'property_fact', source_id: 50, title: 'Private task', status: 'open' },
      { id: 61, property_id: 10, source_type: 'manual', title: 'Shared task', status: 'open' },
    ],
    PropertyTaskStatusEvent: [{ id: 70, property_id: 10, property_task_id: 60, reason: 'Private event', metadata: { private: 'Private metadata' } }],
    HomeItem: [], HomeItemEvidence: [],
  };
  const inKey = Symbol('in');
  const calls = [], queued = [];
  const match = (row, where) => Object.entries(where).every(([key, value]) =>
    Array.isArray(value) ? value.includes(row[key]) : value && typeof value === 'object' ? value[inKey].includes(row[key]) : row[key] === value);
  const models = Object.fromEntries(Object.keys(rows).map(name => [name, {
    findOne: async ({where}) => rows[name].find(row => match(row, where)) || null,
    create: async values => { const row = {id: rows[name].length + 1000, ...values}; rows[name].push(row); return row; },
    update: async () => [1],
    findByPk: async id => rows[name].find(row => row.id === id),
    findAll: async ({where = {}}) => { calls.push(name); rows[name].forEach(row=>{row.createdAt ||= '2026-01-01';}); return rows[name].filter(row => match(row, where)); },
  }]));
  const cache = {};
  function load(name) {
    if (cache[name]) return cache[name];
    const module = {exports: {}};
    vm.runInNewContext(`(function(require,module,exports){${fs.readFileSync(path.join(__dirname, '../services', name + '.js'), 'utf8')}\n})`, { console, Date })(dep => {
      if (dep === './recommendations') return {queueRule:async (_, payload)=>queued.push(payload)};
      if (dep === '../models') return models;
      if (dep === '../models/homeHandover')return {LegacyAccess:models.LegacyAccess,Audience:models.Audience};
      if (dep === '../models/homeItem') return models.HomeItem;
      if (dep === '../models/homeItemEvidence') return models.HomeItemEvidence;
      if (dep === 'sequelize') return {Op: {in: inKey}};
      if (dep === '../config/database') return {transaction: async fn => fn({LOCK: {UPDATE: 'UPDATE'}})};
      if (dep === './pilotAnalyticsService') return {recordEventSilently: async () => null};
      if (dep === './surveyPassageService') return {};
      if (dep.startsWith('./')) return load(dep.slice(2));
      return require(dep);
    }, module, module.exports);
    return cache[name] = module.exports;
  }
  return {rows, models, calls, queued, facts: load('propertyFactService'), tasks: load('propertyTaskService'), documents: load('propertyDocumentService'), records: load('propertyRecordService'), policy: load('propertyContextSourceAccess')};
}

test('flat and grouped facts, task projection, document metadata and history share private source policy', async () => {
  const f = fixture();
  assert.equal((await f.facts.listPropertyFacts(7, 10)).facts.length, 2);
  assert.equal((await f.tasks.listPropertyTasks(7, 10)).length, 2);
  assert.equal((await f.tasks.listTaskStatusEvents(7, 10, 60))[0].reason, 'Private event');
  const peerFacts = await f.facts.listPropertyFacts(8, 10);
  assert.equal(peerFacts.facts.length, 1);
  assert.equal(peerFacts.groupedFacts.risk, undefined);
  assert.equal((await f.tasks.listPropertyTasks(8, 10))[0].title, 'Shared task');
  assert.equal((await f.documents.listPropertyDocuments(8, 10)).length, 0);
  const profile = await f.records.getPropertyRecord(8, 10);
  assert.equal(profile.linkedDocumentCount, 0);
  assert.equal(profile.currentFacts.length, 1);
  await assert.rejects(f.tasks.listTaskStatusEvents(8, 10, 60), {statusCode: 404});
  await assert.rejects(f.tasks.updateTaskStatus(8, 10, 60, {status: 'open'}), {statusCode: 404});
  await assert.rejects(f.facts.listCurrentFactsForProperty(10), {statusCode: 404});
  await assert.rejects(f.documents.listLinkedDocumentsForProperty(10), {statusCode: 404});
});

test('each new read rejects withdrawn, missing, replaced, wrong-home and inactive source chains', async () => {
  for (const change of [
    f => { f.rows.PropertyDocument[0].is_active = false; },
    f => { f.rows.PropertyDocument.splice(0); },
    f => { f.rows.PropertyDocument[0].id = 21; },
    f => { f.rows.PropertyDocument[0].property_id = 11; },
    f => { f.rows.PropertyDocument[0].user_document_id = 31; },
    f => { f.rows.UserDocument[0].is_active = false; },
    f => { f.rows.EvidenceSource.splice(0); },
    f => { f.rows.EvidenceSource[0].property_document_id = null; },
    f => { f.rows.EvidenceSource[0].property_id = 11; },
  ]) {
    const f = fixture(); change(f);
    assert.equal((await f.facts.listPropertyFacts(7, 10)).facts.length, 1, change.toString());
    assert.equal((await f.tasks.listPropertyTasks(7, 10)).length, 1, change.toString());
    await assert.rejects(f.tasks.listTaskStatusEvents(7, 10, 60), {statusCode: 404});
  }
});

test('effective membership dates and read levels deny every domain read', async () => {
  for (const patch of [{user_id: 99}, {property_id: 99}, {end_date: '2000-01-01'}, {relationship_status: 'ended'}, {start_date: '9999-01-01'}, {end_date: new Date().toISOString().slice(0, 10)}, {permission_level: 'none'}]) {
    const f = fixture(); Object.assign(f.rows.PropertyPerson[0], patch);
    for (const read of [() => f.facts.listPropertyFacts(7, 10), () => f.tasks.listPropertyTasks(7, 10), () => f.records.getPropertyRecord(7, 10), () => f.documents.listPropertyDocuments(7, 10)]) {
      await assert.rejects(read());
    }
  }
});

test('HomeItem reminders preserve owner-declared cycles and check document-derived history independently', async () => {
  const f = fixture();
  f.rows.HomeItem.push({id: 90, property_id: 10, archived: true, record: {history: [
    {eventId: 'old', visitId: 'v1', type: 'service', status: 'completed', sourceKind: 'document', evidenceId: 91},
    {eventId: 'new', visitId: 'v2', type: 'service', status: 'completed', sourceKind: 'owner_declaration'},
  ]}});
  f.rows.HomeItemEvidence.push({id: 91, item_id: 90, user_document_id: 30, match_status: 'user_confirmed'});
  f.rows.PropertyTask.push({id: 62, property_id: 10, source_type: 'system', source_model: 'HomeItem', source_id: 90, title: 'Shared reminder', status: 'open', metadata: {eventId: 'new', visitId: 'v2'}});
  f.rows.PropertyTaskStatusEvent.push({id: 71, property_id: 10, property_task_id: 62, reason: 'Latest service', metadata: {eventId: 'new', visitId: 'v2', priorBasis: {eventId: 'old', visitId: 'v1', source: 'Private previous service'}}});
  assert.equal((await f.tasks.listPropertyTasks(8, 10)).length, 2);
  assert.equal((await f.tasks.listTaskStatusEvents(7, 10, 62)).length, 1);
  assert.equal((await f.tasks.listTaskStatusEvents(8, 10, 62)).length, 0);
  f.rows.HomeItemEvidence.splice(0);
  assert.equal((await f.tasks.listTaskStatusEvents(7, 10, 62)).length, 0);
  f.rows.PropertyTask[2].metadata = {eventId: 'old', visitId: 'v1'};
  assert.equal((await f.tasks.listPropertyTasks(7, 10)).length, 2);
  f.rows.HomeItem[0].property_id = 11;
  assert.equal((await f.tasks.listPropertyTasks(7, 10)).length, 2);
});

test('source checks remain bounded by dependency layer for a batch', async () => {
  const f = fixture();
  for (let i = 0; i < 100; i++) f.rows.PropertyTask.push({...f.rows.PropertyTask[0], id: 100 + i});
  await f.tasks.listPropertyTasks(7, 10);
  for (const name of ['PropertyFact', 'EvidenceSource', 'PropertyDocument', 'UserDocument']) assert.equal(f.calls.filter(call => call === name).length, 1, name);
});

test('fact write responses cannot disclose another uploader source and reject before mutation', async () => {
  const f = fixture();
  const payload = {factNamespace: 'risk', factType: 'known_issue', value: 'Roof check', evidenceSourceId: 40};
  await assert.rejects(f.facts.createEvidenceSource(8, 10, {propertyDocumentId: 20}), {statusCode: 404});
  await assert.rejects(f.facts.createPropertyFact(8, 10, payload), {statusCode: 404});
  assert.equal(f.rows.PropertyFact.length, 2);
  assert.equal(f.rows.EvidenceSource.length, 1);
  const result = await f.facts.createPropertyFact(7, 10, payload);
  assert.equal(result.evidenceSource.sourceName, 'Private name');
  const created = await f.facts.createEvidenceSource(7, 10, {propertyDocumentId: 20});
  assert.equal(created.sourceName, 'Private survey');
  assert.equal((await f.facts.createEvidenceSource(7, 10, {userDocumentId: 30})).sourceName, 'Private survey');
});

test('durable classification keeps deleted-source facts and dependent actions private on every read and retry', async () => {
  const f = fixture();
  f.rows.PropertyFact.push({id:52,property_id:10,is_current:true,created_from:'manual',source_access:'unknown',fact_namespace:'risk',fact_type:'known_issue',display_value:'Ambiguous historical private value'});
  f.rows.PropertyTask.push({id:62,property_id:10,status:'open',source_model:'PropertyFact',source_type:'property_fact',source_id:52,title:'Ambiguous dependent action'});
  for (const userId of [7,8]) {
    assert.equal((await f.facts.listPropertyFacts(userId,10)).facts.some(row=>row.id===52),false);
    assert.equal((await f.tasks.listPropertyTasks(userId,10)).some(row=>row.id===62),false);
  }
  // Simulate ON DELETE SET NULL: manual origin survives, durable restriction does too.
  f.rows.EvidenceSource.splice(0);
  f.rows.PropertyFact[0].evidence_source_id=null;
  for(let retry=0;retry<2;retry++) for(const userId of [7,8]) {
    const facts=await f.facts.listPropertyFacts(userId,10);
    assert.deepEqual(Array.from(facts.facts,row=>row.id),[51]);
    assert.deepEqual(Array.from((await f.records.getPropertyRecord(userId,10)).currentFacts,row=>row.id),[51]);
    assert.deepEqual(Array.from(await f.tasks.listPropertyTasks(userId,10),row=>row.id),[61]);
    await assert.rejects(f.tasks.updateTaskStatus(userId,10,60,{status:'open'}),{statusCode:404});
    await assert.rejects(f.tasks.listTaskStatusEvents(userId,10,60),{statusCode:404});
  }
});

test('dependent task generation never persists or refreshes inaccessible and unknown fact proposals', async () => {
  const f=fixture();
  f.rows.PropertyFact.push({id:52,property_id:10,is_current:true,created_from:'manual',source_access:'unknown',fact_namespace:'risk',fact_type:'known_issue',display_value:'Unknown secret'});
  f.rows.PropertyTask[0].generation_key='property:10:fact:50:known_issue_follow_up';
  f.rows.PropertyTask[0].update=async()=>assert.fail('private action refreshed by co-owner');
  await f.tasks.generateTasksForProperty(8,10);
  assert.ok(f.queued.length);
  assert.equal(f.queued.some(p=>[50,52].includes(p.source_id)),false);
  assert.equal(f.rows.PropertyTask.some(row=>row.id!==60&&[50,52].includes(row.source_id)),false);
  assert.equal(f.rows.PropertyTaskStatusEvent.some(row=>row.metadata?.generationKey?.includes('fact:50')||row.metadata?.generationKey?.includes('fact:52')),false);
});

test('surviving manual evidence retains private classification after both document links are deleted', async () => {
  const f=fixture();
  Object.assign(f.rows.EvidenceSource[0],{source_type:'manual',source_access:'private_document'});
  f.rows.PropertyTask.push({id:63,property_id:10,status:'open',source_model:'EvidenceSource',source_type:'manual',source_id:40,title:'Private passage action'});
  assert.equal((await f.facts.listPropertyFacts(7,10)).facts.length,2);
  f.rows.PropertyDocument.splice(0);f.rows.UserDocument.splice(0);
  Object.assign(f.rows.EvidenceSource[0],{property_document_id:null,user_document_id:null});
  for(const userId of [7,8]) {
    assert.equal((await f.facts.listPropertyFacts(userId,10)).facts.length,1);
    assert.deepEqual(Array.from(await f.tasks.listPropertyTasks(userId,10),row=>row.id),[61]);
    for(const taskId of [60,63]) {
      await assert.rejects(f.tasks.updateTaskStatus(userId,10,taskId,{status:'open'}),{statusCode:404});
      await assert.rejects(f.tasks.listTaskStatusEvents(userId,10,taskId),{statusCode:404});
    }
  }
});

test('unknown source cannot authorise a fact even while its document is live', async () => {
  const f=fixture();f.rows.EvidenceSource[0].source_access='unknown';
  assert.equal((await f.facts.listPropertyFacts(7,10)).facts.length,1);
  assert.equal((await f.tasks.listPropertyTasks(7,10)).length,1);
});

test('read-only members get 403 for writes and review locks the relationship in the caller transaction', async () => {
  const f = fixture();
  const transaction = { LOCK: { UPDATE: 'update' } };
  const member = f.rows.PropertyPerson[0];
  member.permission_level = 'read';
  for (const write of [
    () => f.tasks.reviewAuthority(7, 10, transaction),
    () => f.records.updatePropertyRecord(7, 10, {}),
    () => f.documents.assertCanLinkToProperty(7, 10),
    () => f.facts.createEvidenceSource(7, 10, { sourceType: 'manual', sourceName: 'Fixture' }),
  ]) await assert.rejects(write(), { statusCode: 403 });

  member.permission_level = 'manage';
  f.models.PropertyPerson.findOne = async query => {
    assert.equal(query.where.user_id, 7);
    assert.equal(query.where.property_id, 10);
    assert.equal(query.transaction, transaction);
    assert.equal(query.lock, transaction.LOCK.UPDATE);
    return member;
  };
  assert.equal(await f.tasks.reviewAuthority(7, 10, transaction), member);
});

test('membership never grants an omitted or unknown permission', async () => {
  const { propertyAccess } = require('../services/propertyAccess');
  const { models } = fixture();
  class Denied extends Error {
    constructor(message, statusCode) { super(message); this.statusCode = statusCode; }
  }
  const check = propertyAccess(models.PropertyPerson, Denied, 'Denied');
  for (const permission of [undefined, 'unknown', 'manage']) {
    await assert.rejects(check({ userId: 7, propertyId: 10, permission }), { statusCode: 403 });
  }
});
