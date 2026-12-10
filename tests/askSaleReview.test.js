const test=require('node:test');
const assert=require('node:assert/strict');
const {review,isSaleRequest}=require('../services/askSaleReview');
const title=(component='flat')=>({id:1,factNamespace:'title_review',factType:'component_coverage',verificationStatus:'evidence_verified',value:{component,titleNumber:'TEST-1',synthetic:true},evidenceSource:{sourceName:'Synthetic title extract',sourceDate:'2026-12-09',sourceType:'system_document',excerpt:'Title TEST-1 identifies the illustrative flat.'}});
const intent=(value='included')=>({id:2,factNamespace:'title_review',factType:'transfer_intent',verificationStatus:'user_confirmed',value:{component:'flat',titleNumber:'TEST-1',intent:value,synthetic:true}});
test('typed sale question routes without preset',()=>assert.ok(isSaleRequest('Does the sale include both the flat and garage?')));
test('independent matching title and intent support inclusion',()=>{const r=review([title(),intent()],7);assert.equal(r.components[0].outcome,'included');assert.equal(r.components[1].outcome,'unresolved');assert.match(r.assistantReply,/Synthetic title extract/);assert.match(r.assistantReply,/separately confirmed record/);});
test('coverage alone never proves transfer intent',()=>assert.equal(review([title()],7).components[0].outcome,'unresolved'));
test('intent alone never proves title coverage',()=>assert.equal(review([intent()],7).components[0].outcome,'unresolved'));
test('explicit exclusion remains excluded',()=>assert.equal(review([title(),intent('excluded')],7).components[0].outcome,'excluded'));
test('mismatched, disputed, duplicate and unreadable evidence fail closed',()=>{
 for(const rows of [[title(),{...intent(),value:{...intent().value,titleNumber:'OTHER'}}],[{...title(),verificationStatus:'disputed'},intent()],[title(),title(),intent()],[{...title(),evidenceSource:null},intent()],[title(),intent(),intent('excluded')]])assert.equal(review(rows,7).components[0].outcome,'unresolved');
});

test('ordinary questions retain normal Ask routing',()=>{for(const q of ['Selling my flat','What is a garage sale?','How do I transfer a title?'])assert.equal(isSaleRequest(q),false);});
test('expired and future-dated title or intent remain unresolved',()=>{for(const bad of [{validTo:'2020-01-01'},{validFrom:'2099-01-01'},{isCurrent:false}]){assert.equal(review([{...title(),...bad},intent()],7).components[0].outcome,'unresolved');assert.equal(review([title(),{...intent(),...bad}],7).components[0].outcome,'unresolved');}});
test('authenticated Ask enforces property membership before resolving sale and bypasses external retrieval',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 let denied=false, reads=0,created=[];
 const history={count:async()=>0,findAll:async()=>[],findOne:async()=>null,create:async row=>{created.push(row);return {...row,id:1};}};
 const deps={openai:class{},sequelize:{Op:{}},'../../config/env':{ai:{OpenAIKey:'test'}},'../../models/index':{User:{findByPk:async()=>({id:7})},ChatHistory:history,GuestChatSession:history},'../../services/vectorStore':{},'../../services/webSearchService':{},'../../services/pilotAnalyticsService':{},'../../services/unifiedRetrievalService':{requirePropertyMembership:async(user,property)=>{assert.equal(user,7);assert.equal(property,42);if(denied)throw Object.assign(new Error('denied'),{statusCode:404});}},'../../services/askSaleReview':{isSaleRequest,execute:async(user,property)=>{reads++;assert.equal(user,7);assert.equal(property,42);return review([title(),intent()],42);}}};
 const base=path.resolve(__dirname,'../Controllers/AI');
 const sandbox={module:{exports:{}},console:{error(){}},process:{env:{}},require:name=>deps[name]??(name==='node:crypto'?require(name):require(path.resolve(base,name)))};
 vm.runInNewContext(fs.readFileSync(path.join(base,'ai_chat.js'),'utf8'),sandbox);
 const request=async()=>{let status;let payload;await sandbox.module.exports.handleChat({user:{id:7},body:{userMessage:'Does the sale include both flat and garage?',propertyId:42,search_web:true}},{status(code){status=code;return this;},json(value){payload=value;return value;}});return {status,payload};};
 const result=await request();assert.equal(result.status,201);assert.equal(result.payload.data.saleResult.components[0].outcome,'included');assert.equal(created[0].property_id,42);assert.equal(created[0].evidence_scope.kind,'private');
 denied=true;const blocked=await request();assert.ok(blocked.status>=400);assert.equal(reads,1,'revoked membership never reaches sale records');assert.equal(created.length,1);
});
test('sale service uses current permission-filtered facts and propagates access denial',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');let denied=false,calls=[];
 const sandbox={module:{exports:{}},require:name=>{assert.equal(name,'./propertyFactService');return {listPropertyFacts:async(user,home)=>{calls.push([user,home]);if(denied)throw new Error('Property record not found');return {facts:[]};}};}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/askSaleReview.js'),'utf8'),sandbox);
 const execute=sandbox.module.exports.execute;
 const r=await execute(7,42,'Does the sale include the flat and garage?');assert.ok(r.components.every(c=>c.outcome==='unresolved'));assert.deepEqual(calls,[[7,42]]);
 denied=true;await assert.rejects(execute(8,42,'Does the sale include the flat and garage?'),/not found/);
 assert.equal(await execute(7,42,'What is a garage sale?'),null);assert.equal(calls.length,2);
});
