const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function fixture() {
 const state={link:{id:4},role:'contribute',pageValid:true,existing:null,reads:0,links:0,creates:0};
 const selection={documentId:9,propertyDocumentId:4,pageNumber:2,start:0,end:20,digest:'a'.repeat(64)};
 const survey={normalizeSelection:v=>v,findActiveLink:async()=>state.link,
  getPage:async()=>{state.reads++;return {};},selectionMatchesPage:()=>state.pageValid,
  selectionMatchesSource:async()=>true};
 const models={PropertyPerson:{findOne:async()=>state.role?{relationship_status:'active',permission_level:state.role}:null},
  PropertyTask:{findOne:async()=>state.existing,create:async value=>{state.creates++;return {id:8,...value};}},
  PropertyTaskStatusEvent:{create:async()=>{}}};
 const deps={'./propertyReadPermission':require('../services/propertyReadPermission'),'./propertyContextSourceAccess':()=>({prepare:async()=>{},task:async()=>true}),'sequelize':{Op:{}},'../config/database':{transaction:async fn=>fn({LOCK:{UPDATE:'UPDATE'}})},'../models':models,
  './surveyPassageService':survey,'./propertyDocumentService':{linkUserDocumentToProperty:async()=>{state.links++;return {id:4};}},
  './propertyFactService':{createEvidenceSource:async()=>({id:11})},'./pilotAnalyticsService':{recordEventSilently: async () => null}};
 const sandbox={module:{exports:{}},require:name=>{assert.ok(name in deps,name);return deps[name];}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../services/propertyTaskService'),'utf8'),sandbox);
 const payload={title:'Ask a roofer to inspect the slipped tiles',requestId:'test-request-123456',passage:selection};
 return {state,service:sandbox.module.exports,payload};
}
test('Ask source save uses exact active association and reads verified page once',async()=>{
 const {state,service,payload}=fixture();
 const result=await service.createFollowUp(1,2,payload);
 assert.equal(result.created,true);assert.equal(state.reads,1);assert.equal(state.links,0);assert.equal(state.creates,1);
});
test('removed or replaced Ask source association cannot be implicitly relinked on save or retry',async()=>{
 for (const retry of [false,true]) for (const link of [null,{id:5}]) {
  const {state,service,payload}=fixture();state.link=link;
  if(retry)state.existing={title:payload.title,due_date:null,source_id:11};
  await assert.rejects(service.createFollowUp(1,2,payload),e=>e.statusCode===409);
  assert.equal(state.links,0);assert.equal(state.creates,0);
 }
});
test('changed PDF and revoked membership reject idempotent Ask retry',async()=>{
 const {state,service,payload}=fixture();state.existing={title:payload.title,due_date:null,source_id:11};
 state.pageValid=false;
 await assert.rejects(service.createFollowUp(1,2,payload),e=>e.statusCode===409);
 state.pageValid=true;state.role=null;
 await assert.rejects(service.createFollowUp(1,2,payload),e=>e.statusCode===404);
 state.role='read';
 await assert.rejects(service.createFollowUp(1,2,payload),e=>e.statusCode===403);
 assert.equal(state.creates,0);
});
test('unchanged Ask retry is idempotent after reauthorising page and source',async()=>{
 const {state,service,payload}=fixture();state.existing={title:payload.title,due_date:null,source_id:11};
 assert.equal((await service.createFollowUp(1,2,payload)).created,false);
 assert.equal(state.reads,1);assert.equal(state.creates,0);
});
