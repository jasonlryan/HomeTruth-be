"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const origin = require("../services/propertyFactOrigin");
const migration = require("../migrations/20261204090000-add-property-fact-source-access");

test("new facts require deliberate unsourced sharing; derived source classification cannot downgrade", () => {
  assert.equal(origin.forInsert({created_from:"manual"}),"unknown");
  assert.equal(origin.deliberateFact({created_from:"manual"}),"property_shared");
  assert.equal(origin.deliberateFact({created_from:"system"}),"property_shared");
  assert.equal(origin.deliberateFact({created_from:"partner_api"}),"unknown");
  for (const record of [{created_from:"manual",evidence_source_id:40},{created_from:"ocr"},{created_from:"ai"}]) {
    assert.equal(origin.deliberateFact(record),"source_required");
  }
  assert.equal(origin.forUpdate({source_access:"source_required"},
    {source_access:"property_shared",created_from:"manual",evidence_source_id:null}),"source_required");
  assert.equal(origin.forUpdate({source_access:"unknown"},
    {source_access:"property_shared",created_from:"manual"}),"unknown");
  assert.equal(origin.forUpdate({source_access:"property_shared"},
    {source_access:"property_shared",created_from:"manual",evidence_source_id:40}),"source_required");
});

test("evidence remembers private document origin after both source associations disappear", () => {
  assert.equal(origin.evidenceForInsert({source_type:"manual"}),"unknown");
  assert.equal(origin.deliberateEvidence({source_type:"manual"}),"property_reference");
  for (const record of [{source_type:"manual",property_document_id:20},
    {source_type:"manual",user_document_id:30},{source_type:"user_document"},{source_type:"ai_extraction"}]) {
    assert.equal(origin.deliberateEvidence(record),"private_document");
  }
  const detached={source_type:"manual",property_document_id:null,user_document_id:null,source_access:"property_reference"};
  assert.equal(origin.evidenceForUpdate({source_access:"private_document"},detached),"private_document");
  assert.equal(origin.evidenceForUpdate({source_access:"unknown"},detached),"unknown");
});

function modelDefinition(file) {
  const module={exports:{}};
  const DataTypes=new Proxy({}, {get:(_object,type)=>(...args)=>({type,args})});
  const sandbox={module,require:name=>{
    if(name==="sequelize")return {DataTypes};
    if(name==="../config/database")return {define:(_name,attributes,options)=>({attributes,options})};
    if(name==="../services/propertyFactOrigin")return origin;
    throw Error(name);
  }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../models",file),"utf8"),sandbox);
  return module.exports;
}

test("model defaults fail closed and validated instance updates preserve source classifications", () => {
  for(const [file,privateClass] of [["propertyFact.js","source_required"],["evidenceSource.js","private_document"]]) {
    const model=modelDefinition(file);
    assert.equal(model.attributes.source_access.defaultValue,"unknown");
    assert.equal(model.attributes.source_access.allowNull,false);
    const row={source_access:"property_shared",created_from:"manual",source_type:"manual",isNewRecord:false,
      _previousDataValues:{source_access:privateClass},get(){return this;}};
    model.options.hooks.beforeValidate(row);
    assert.equal(row.source_access,privateClass);
    assert.throws(()=>model.options.hooks.beforeBulkUpdate({attributes:{source_access:"property_shared"}}),/origin/);
    assert.doesNotThrow(()=>model.options.hooks.beforeBulkUpdate({attributes:{is_current:false}}));
  }
});

function migrationFixture({partial=false,facts=0,sources=0}={}) {
  const columns={property_facts:partial?{source_access:{}}:{},evidence_sources:{}};
  const statements=[],removed=[],added=[];
  const qi={
    describeTable:async name=>columns[name],
    addColumn:async(name,column,definition)=>{added.push([name,column,definition]);columns[name][column]=definition;},
    removeColumn:async(name,column)=>{removed.push(name);delete columns[name][column];},
    sequelize:{query:async sql=>{statements.push(sql);return sql.includes("COUNT(*)")?[[{count:sql.includes("FROM property_facts")?facts:sources}]]:[[],{}];}},
  };
  return {qi,statements,removed,added};
}

test("migration resumes partial DDL, never promotes ambiguous rows, and requires no trigger privilege",async()=>{
  const f=migrationFixture({partial:true});
  const types={ENUM:(...values)=>values};
  await migration.up(f.qi,types);
  assert.deepEqual(f.added.map(row=>row[0]),["evidence_sources"]);
  assert.equal(f.added[0][2].defaultValue,"unknown");
  assert.equal(f.statements.length,2);
  assert(f.statements.every(sql=>sql.startsWith("UPDATE ")&&!/TRIGGER|SUPER|property_shared|property_reference/.test(sql)));
  await migration.up(f.qi,types);
  assert.equal(f.added.length,1,"retry does not duplicate columns");
});

test("rollback refuses any unknown/derived fact or source before dropping either column; safe state reverses",async()=>{
  for(const counts of [{facts:1,sources:0},{facts:0,sources:1}]) {
    const f=migrationFixture(counts);await migration.up(f.qi,{ENUM:()=>[]});
    await assert.rejects(migration.down(f.qi),/forward fix/);
    assert.equal(f.removed.length,0);
  }
  const safe=migrationFixture();await migration.up(safe.qi,{ENUM:()=>[]});
  await migration.down(safe.qi);
  assert.deepEqual(safe.removed,["property_facts","evidence_sources"]);
  await migration.up(safe.qi,{ENUM:()=>[]});
  assert.equal(safe.added.length,4);
});

function writerFixture() {
  const created=[],retired=[];
  const candidates=[{id:1,source_access:"property_shared"},{id:2,source_access:"source_required"},{id:3,source_access:"unknown"}];
  const inKey=Symbol("in");
  const models={PropertyPerson:{findOne:async()=>({relationship_status:"active",permission_level:"contribute"})},
    PropertyFact:{findAll:async()=>candidates,update:async(_value,options)=>{retired.push(...options.where.id[inKey]);return [1];},create:async value=>{created.push(value);return {id:99,...value};}},
    EvidenceSource:{findOne:async()=>({id:40,source_access:"private_document"}),create:async value=>{created.push(value);return {id:40,...value};}},
    PropertyDocument:{findOne:async()=>({id:20,user_document_id:30})},UserDocument:{findOne:async()=>({id:30,name:"Private survey"})}};
  const policy=()=>({prepare:async()=>{},evidence:async()=>true,fact:async fact=>fact.id===1});
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../services/propertyFactService.js"),"utf8"),{
    module,console,require:name=>{
      if(name==="../models")return models;
      if(name==="sequelize")return {Op:{in:inKey}};
      if(name==="../config/database")return {transaction:async operation=>operation({LOCK:{UPDATE:"UPDATE"}})};
      if(name==="./propertyContextSourceAccess")return policy;
      if(name==="./pilotAnalyticsService")return {recordEventSilently: async () => null};
      return require(path.resolve(__dirname,"../services",name));
    },
  });
  return {service:module.exports,created,retired};
}

test("authoritative fact writer ignores client classification and retires only accessible current candidates",async()=>{
  const f=writerFixture();
  await f.service.createPropertyFact(7,10,{factNamespace:"risk",factType:"known_issue",value:"Declared issue",source_access:"source_required"});
  assert.equal(f.created[0].source_access,"property_shared");
  assert.deepEqual(f.retired,[1],"private coowner and unknown records are not retired");
  await f.service.createPropertyFact(7,10,{factNamespace:"risk",factType:"known_issue",value:"Derived issue",evidenceSourceId:40,source_access:"property_shared"});
  assert.equal(f.created.at(-1).source_access,"source_required");
});

test("evidence writer makes private manual sources explicit while classifying a deliberate standalone reference",async()=>{
  const f=writerFixture();
  await f.service.createEvidenceSource(7,10,{sourceType:"manual",userDocumentId:30,source_access:"property_reference"});
  assert.equal(f.created[0].source_access,"private_document");
  await f.service.createEvidenceSource(7,10,{sourceType:"manual",sourceName:"Owner declaration",source_access:"private_document"});
  assert.equal(f.created[1].source_access,"property_reference");
});
