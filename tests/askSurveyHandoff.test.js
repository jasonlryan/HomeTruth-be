const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const handoff = require('../services/askSurveyHandoff');
test('recognises personal survey findings narrowly', () => {
  for (const q of ['What did my survey flag?', 'What did my survey say about the roof?', 'Does my survey flag damp?', 'Don’t search the web. What did my survey flag?', 'What does the building survey say?', 'Summarise our survey', 'Show my survey findings']) assert.equal(handoff.isSurveyRequest(q),true,q);
  assert.equal(handoff.isFindingsRequest('Upload my survey'),false);
  assert.equal(handoff.isFindingsRequest('Show me my survey'),false);
  for (const q of ['What is a survey?', 'Find a surveyor', 'What did my customer survey flag?', 'What does my warranty say?']) assert.equal(handoff.isSurveyRequest(q),false,q);
});
test('survey Ask bypasses all generic retrieval for guest and authenticated callers; stores no evidence', async () => {
  const saved=[]; const calls=[]; const aiCalls=[]; let rows=[];
  let existing;
  const history={count:async()=>0, findAll:async()=>rows, findOne:async ({where})=>where.id===1&&where.user_id===7?existing:null, create:async value=>{saved.push(value);return {...value,id:1};}};
  const result={status:'answered',message:'Private defect',propertyId:42,documentId:8,findings:[{text:'Private defect',citation:{excerpt:'Secret'}}]};
  const deps={openai:class {constructor(){this.chat={completions:{create:async request=>{aiCalls.push(request);return {choices:[{message:{content:'General answer'}}]};}}};}},sequelize:{Op:{}}, '../../config/env':{ai:{OpenAIKey:'test'}},
    '../../models/index':{User:{findByPk:async()=>({id:7})},ChatHistory:history,GuestChatSession:history},
    '../../models/guestChatClaim':{findByPk:async()=>null},
    '../../services/guestChatSessionLock':async (_db,_id,fn)=>fn({user_id:null},{}),
    '../../services/surveyFindingService':{answer:async (...args)=>{calls.push(args);return result;}},
    '../../services/vectorStore':{searchSimilarChunks:async()=>[]},'../../services/webSearchService':{},'../../services/unifiedRetrievalService':{requirePropertyMembership:async()=>{}},'../../services/pilotAnalyticsService':{}};
  const base=path.resolve(__dirname,'../Controllers/AI');
  const sandbox={module:{exports:{}},console,process:{env:{}},require:name=>deps[name]??(name==='node:crypto'?require(name):require(path.resolve(base,name)))};
  vm.runInNewContext(fs.readFileSync(path.join(base,'ai_chat.js'),'utf8'),sandbox);
  const request=async (method,req,expected)=>{let code;const res={status(value){code=value;return this;},json(value){return JSON.parse(JSON.stringify(value));}};const value=await sandbox.module.exports[method](req,res);if(expected) assert.equal(code,expected); else assert.ok(code<300,JSON.stringify(value));return value.data;};
  const body={userMessage:'What did my survey flag?',search_web:true,propertyId:42,surveyContext:{documentId:8}};
  const guest=await request('handleAnonymousChat',{body});
  assert.deepEqual(guest.actions,[{actionId:handoff.actionId}]);
  const auth=await request('handleChat',{user:{id:7},body});
  assert.deepEqual(auth.actions,[{actionId:handoff.actionId,propertyId:42,documentId:8}]);
  assert.equal(auth.surveyResult.message,'Private defect');
  assert.equal(JSON.stringify(saved).includes('Private defect'),false);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[[7,{propertyId:42,documentId:8,question:body.userMessage}]]);
  assert.deepEqual(handoff.offerForStoredReply(saved[1]).actions,auth.actions);
  existing={...saved[1],update:async value=>{Object.assign(existing,value);return existing;}};
  const continued=await request('handleChat',{user:{id:7},body:{...body,surveyContext:{documentId:8,chatHistoryId:1}}});
  assert.equal(continued.conversation_id,existing.conversation_id);
  assert.equal(saved.length,2,'continuation updates original turn');
  await request('handleChat',{user:{id:7},body:{...body,surveyContext:{chatHistoryId:999}}},404);
  assert.equal(calls.length,2,'unowned continuation never resolves evidence');
  assert.equal(existing.action.documentId,8);
  assert.equal(JSON.stringify(existing).includes('Private defect'),false);
  const unsupported=await request('handleChat',{user:{id:7},body:{userMessage:'Upload my survey',search_web:true}});
  assert.equal(unsupported.surveyResult.status,'unsupported');
  assert.equal(unsupported.actions,undefined);
  assert.equal(calls.length,2,'unsupported operations never execute the findings service');
  existing.property_id=null;existing.action={actionId:handoff.actionId};
  rows=[{id:9,user_id:7,property_id:55,userMessage:'An authorised later home question',conversation_id:existing.conversation_id}];
  await request('handleChat',{user:{id:7},body:{userMessage:body.userMessage,surveyContext:{chatHistoryId:1}}});
  assert.equal(calls.at(-1)[1].propertyId,55,'claimed unscoped survey turn reuses the revalidated durable conversation scope');
  rows=[{user_message:'What did my survey flag? Secret address',assistant_reply:'Secret detail',action:{actionId:handoff.actionId}}];
  await request('handleAnonymousChat',{body:{userMessage:'What is stamp duty?',sessionId:'general'}});
  assert.equal(JSON.stringify(aiCalls).includes('Secret'),false,'private survey turns stay out of later generic prompts');
});

test('guest claim strips all survey context and evidence',async()=>{
 const created=[];
 const base=path.resolve(__dirname,'../services');
 const sandbox={module:{exports:{}},require:name=>name==='./guestChatSessionLock'?async (_db,_id,fn)=>fn({user_id:null,update:async()=>{}},{LOCK:{UPDATE:'UPDATE'}}):name==='node:crypto'?require(name):require(path.resolve(base,name))};
 vm.runInNewContext(fs.readFileSync(path.join(base,'guestChatClaim.js'),'utf8'),sandbox);
 await sandbox.module.exports({db:{},Claim:{},ChatHistory:{findOne:async()=>null,create:async row=>created.push(row)},GuestChatSession:{findAll:async()=>[{id:1,user_message:'What did my survey flag?',assistant_reply:handoff.reply,action:{actionId:handoff.actionId,propertyId:999,documentId:99,result:{message:'secret'}}}],destroy:async()=>{}}},{userId:7,sessionId:'guest'});
 assert.deepEqual(JSON.parse(JSON.stringify(created[0].action)),{actionId:handoff.actionId});
 assert.equal(created[0].assistantReply,handoff.signedInReply);
});
