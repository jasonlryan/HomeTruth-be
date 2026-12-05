const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const scope = require('../services/chatScope');

function fixture(concernService) {
  const rows = [], modelCalls = [], retrievalCalls = [], searchCalls = [];
  let choices = [{id:10,label:'First home'},{id:20,label:'Second home'}];
  const revoked = new Set();
  const history = {
    count:async({where})=>where.conversation_id?rows.filter(row=>row.user_id===where.user_id&&row.conversation_id===where.conversation_id).length:0,
    findAll:async({where})=>rows.filter(row=>row.user_id===where.user_id && (!where.conversation_id || row.conversation_id===where.conversation_id)),
    findOne:async({where})=>rows.find(row=>row.id===where.id && row.user_id===where.user_id),
    findAndCountAll:async({where})=>({count:rows.filter(row=>row.user_id===where.user_id).length,rows:rows.filter(row=>row.user_id===where.user_id)}),
    create:async value=>{
      const row={...value,id:rows.length+1,toJSON(){return {...this};},update:async value=>{Object.assign(row,value);return row;}};
      rows.push(row);return row;
    },
  };
  const requirePropertyMembership = async (_user,property)=>{
    if(revoked.has(Number(property))) throw Object.assign(Error('Property record not found'),{name:'UnifiedRetrievalAccessError',statusCode:404});
  };
  const deps = {
    ...(concernService ? {'../../services/askConcernAccount':concernService} : {}),
    openai:class {constructor(){this.chat={completions:{create:async request=>{modelCalls.push(request);return {choices:[{message:{content:'Current authorised answer'}}]};}}};}},
    sequelize:{Op:{},QueryTypes:{SELECT:'SELECT'}},'../../config/env':{ai:{OpenAIKey:'test'}},
    '../../models/index':{User:{findByPk:async()=>({id:7})},ChatHistory:history},
    '../../services/chatScope':{...scope,homeChoices:async()=>choices},
    '../../services/webSearchService':{searchWeb:async query=>{searchCalls.push(query);return {hasResults:false};}},
    '../../services/vectorStore':{},'../../services/pilotAnalyticsService':{recordEvent:async()=>{}},
    '../../services/unifiedRetrievalService':{
      requirePropertyMembership,
      assembleAssistantContext:async options=>{
        retrievalCalls.push(options);if(options.propertyId)await requirePropertyMembership(options.userId,options.propertyId);
        return {contextText:options.propertyId?`Current evidence for home ${options.propertyId}`:'Public guidance',
          sourceSummary:{sourceClasses:options.propertyId?['property_record']:[]},scope:{propertyId:options.propertyId}};
      },
    },
  };
  const base=path.resolve(__dirname,'../Controllers/AI');
  const sandbox={module:{exports:{}},console,process:{env:{}},require:name=>deps[name]??require(path.resolve(base,name))};
  vm.runInNewContext(fs.readFileSync(path.join(base,'ai_chat.js'),'utf8'),sandbox);
  const call=async(method,body,user=7)=>{
    let status;let output;
    await sandbox.module.exports[method]({user:{id:user},body,query:body},{status(value){status=value;return this;},json(value){output=JSON.parse(JSON.stringify(value));return output;}});
    return {status,...output};
  };
  return {rows,history,modelCalls,retrievalCalls,searchCalls,revoked,call,setChoices:value=>choices=value};
}

test('two-home Ask resolves once, updates original request, persists scope and isolates reopen/switch/account',async()=>{
  const f=fixture();
  const question='What needs attention in my home?';
  const first=await f.call('handleChat',{userMessage:question,search_web:true});
  assert.equal(first.data.homeContext.status,'property_required');
  assert.equal(f.retrievalCalls.length,0);assert.equal(f.modelCalls.length,0);assert.equal(f.searchCalls.length,0);
  const selected=await f.call('handleChat',{userMessage:question,propertyId:20,homeContext:{chatHistoryId:1}});
  assert.equal(selected.status,201);assert.equal(f.rows.length,1);assert.equal(f.rows[0].property_id,20);
  assert.equal(selected.data.conversation_id,first.data.conversation_id);
  assert.equal(selected.data.chatHistory.length,1);
  assert.equal(selected.data.remainingQuestions,5);
  f.rows[0].is_saved=true;
  const retried=await f.call('handleChat',{userMessage:question,propertyId:20,homeContext:{chatHistoryId:1}});
  assert.equal(retried.status,201);assert.equal(f.rows.length,1);assert.equal(retried.data.chatHistory.length,1);
  assert.equal(retried.data.remainingQuestions,5);
  assert.equal(f.rows[0].is_saved,true,'home selection retry preserves existing saved state');
  const mismatched=await f.call('handleChat',{userMessage:question,propertyId:20,conversation_id:'wrong',homeContext:{chatHistoryId:1}});
  assert.equal(mismatched.status,400);
  await f.call('handleChat',{userMessage:'What should I do next?',conversation_id:first.data.conversation_id,search_web:true});
  assert.equal(f.retrievalCalls.at(-1).propertyId,20);
  assert.equal(JSON.stringify(f.modelCalls.at(-1)).includes(question),false,'old private questions are not replayed');
  await f.call('handleChat',{userMessage:'Check the roof',conversation_id:first.data.conversation_id,propertyId:10,search_web:true});
  assert.equal(f.retrievalCalls.at(-1).propertyId,10);
  assert.equal(JSON.stringify(f.modelCalls.at(-1)).includes('home 20'),false);
  assert.equal(f.searchCalls.length,0);
  const denied=await f.call('handleChat',{userMessage:question,propertyId:10,homeContext:{chatHistoryId:1}},8);
  assert.equal(denied.status,404);
  f.revoked.add(10);const before=f.modelCalls.length;
  assert.equal((await f.call('handleChat',{userMessage:'Check again',conversation_id:first.data.conversation_id})).status,404);
  assert.equal(f.modelCalls.length,before);
  const retrieved=f.retrievalCalls.length;
  assert.equal((await f.call('handleChat',{userMessage:'Upload my survey',conversation_id:first.data.conversation_id})).status,404);
  assert.equal(f.retrievalCalls.length,retrieved,'unsupported private operation cannot return revoked home history');
});

test('one eligible home auto-resolves; no home never retrieves all-home documents',async()=>{
  const f=fixture();f.setChoices([{id:10,label:'Only home'}]);
  await f.call('handleChat',{userMessage:'What needs attention in my home?'});
  assert.equal(f.rows[0].property_id,10);
  f.setChoices([]);
  const missing=await f.call('handleChat',{userMessage:'What needs attention in my home?'});
  assert.equal(missing.data.homeContext.status,'property_missing');
  await f.call('handleChat',{userMessage:'What does a warranty cover?',search_web:true});
  assert.equal(f.retrievalCalls.at(-1).includeUserDocuments,false);
});

test('provider receives only fixed public topics, never raw questions; new public history remains usable',async()=>{
  const f=fixture();
  const publicQuestion='Explain stamp duty using an example';
  const first=await f.call('handleChat',{userMessage:publicQuestion,search_web:true});
  assert.deepEqual(f.searchCalls,['UK stamp duty homebuyer guidance']);
  assert.equal(f.rows[0].evidence_scope.kind,'public');
  await f.call('handleChat',{userMessage:'Explain the surcharge',conversation_id:first.data.conversation_id});
  assert.equal(JSON.stringify(f.modelCalls.at(-1)).includes(publicQuestion),true);
  await f.call('handleChat',{userMessage:'Stamp duty at 82 Secret Lane AB1 2CD',search_web:true});
  assert.equal(f.searchCalls.length,1);
  await f.call('handleChat',{userMessage:'A novel unrecognised address question',search_web:true});
  assert.equal(f.searchCalls.length,1,'no raw fallback query');
});

test('mixed history preserves public rows and redacts revoked home rows and unverified private answers',async()=>{
  const f=fixture();
  f.rows.push({id:1,user_id:7,conversation_id:'public',userMessage:'Public question',assistantReply:'Public answer',evidence_scope:{kind:'public'}},
    {id:2,user_id:7,conversation_id:'private',property_id:10,userMessage:'Secret home question',assistantReply:'Withdrawn document answer'},
    {id:3,user_id:7,conversation_id:'allowed',property_id:20,userMessage:'Other question',assistantReply:'Unverified source answer'},
    {id:4,user_id:8,conversation_id:'other-account',userMessage:'Other account secret',assistantReply:'Other account secret'});
  f.revoked.add(10);
  const history=await f.call('getUserChatHistory',{});
  assert.equal(history.status,200);assert.equal(history.data.totalCount,3);
  const text=JSON.stringify(history);
  assert.equal(text.includes('Public answer'),true);
  for(const secret of ['Secret home question','Withdrawn document answer','Unverified source answer','Other account secret']) assert.equal(text.includes(secret),false,secret);
  assert.equal(text.includes('Other question'),true);
});

test('scope never guesses ownership of ambiguous historical unscoped content',()=>{
  const result=scope.resolve(20,[{property_id:10,userMessage:'First home'}, {userMessage:'Ambiguous legacy'}, {property_id:20,userMessage:'Second home'}]);
  assert.deepEqual(result.history.map(row=>row.userMessage),['Second home']);
});

test('list previews never disclose private or ambiguous legacy questions',async()=>{
  const f=fixture();
  f.rows.push({id:1,user_id:7,userMessage:'Public advice',evidence_scope:{kind:'public'}},
    {id:2,user_id:7,userMessage:'Hidden survey defect',property_id:10},
    {id:3,user_id:7,userMessage:'Ambiguous legacy source excerpt'});
  f.history.sequelize={query:async sql=>sql.includes('totalCount')?[{totalCount:3}]:f.rows.map(row=>({conversation_id:`c${row.id}`,previewId:row.id,latestId:row.id,messageCount:1}))};
  const list=await f.call('getConversationList',{});
  assert.equal(list.status,200);
  const text=JSON.stringify(list);
  assert.equal(text.includes('Public advice'),true);
  assert.equal(text.includes('Hidden survey defect'),false);
  assert.equal(text.includes('Ambiguous legacy source excerpt'),false);
});

test('home choices exclude future, expired and revoked relationships',async()=>{
  let selectedIds;
  const relationships=[
    {property_id:10,relationship_status:'active',permission_level:'read'},
    {property_id:20,relationship_status:'active',permission_level:'read',start_date:'2999-01-01'},
    {property_id:30,relationship_status:'active',permission_level:'read',end_date:'2000-01-01'},
    {property_id:40,relationship_status:'revoked',permission_level:'admin'},
  ];
  const models={PropertyPerson:{findAll:async()=>relationships},Property:{findAll:async({where})=>{selectedIds=where.id;return [{id:10}];}},PropertyAddress:{findOne:async()=>({address_line_1:'Eligible home'})}};
  const sandbox={module:{exports:{}},require:name=>name==='../models'?models:require('../services/propertyReadPermission')};
  vm.runInNewContext(fs.readFileSync(require.resolve('../services/chatScope'),'utf8'),sandbox);
  const choices=await sandbox.module.exports.homeChoices(7);
  assert.deepEqual(Array.from(selectedIds),[10]);assert.equal(choices[0].label,'Eligible home');
});


test('concern history reread preserves saved state and unchanged safe marker',async()=>{
  const handoff=require('../services/askConcernAccount');
  let reads=0;
  const f=fixture({...handoff,execute:async(_u,p,q,id,onResult)=>{
    reads++;
    const result={status:'answered',propertyId:p,concernId:'concern-a',assertions:[],assistantReply:'Fresh current evidence'};
    await onResult(result,{LOCK:{UPDATE:'UPDATE'}});
    return result;
  }});
  const initial=await f.call('handleChat',{userMessage:'What happened about the gutter staining?',propertyId:10,is_saved:true});
  const row=f.rows[0];
  let updates=0;
  row.update=async value=>{updates++;Object.assign(row,value);return row;};
  const resumed=await f.call('handleChat',{userMessage:row.userMessage,propertyId:10,concernContext:{chatHistoryId:row.id,concernId:'concern-a'}});
  assert.equal(initial.status,201);assert.equal(resumed.status,201);
  assert.equal(row.is_saved,true);assert.equal(updates,0);assert.equal(reads,2);
  assert.equal(resumed.data.savedChat.assistantReply,'Fresh current evidence');
  assert.equal(row.assistantReply,handoff.storedReply);
});

test('transient concern refresh leaves pending clarification and saved status intact',async()=>{
  const handoff=require('../services/askConcernAccount');
  let fail=false;
  const f=fixture({...handoff,execute:async(_u,p,q,id,onResult)=>{
    if(fail) throw Error('temporary source failure');
    const result={status:'clarification',assertions:[],assistantReply:'Which concern?',action:{actionId:handoff.actionId,propertyId:p,options:[{concernId:'a',label:'Readable choice A'},{concernId:'b',label:'Readable choice B'}]}};
    await onResult(result,{LOCK:{UPDATE:'UPDATE'}});return result;
  }});
  await f.call('handleChat',{userMessage:'What happened about the gutter staining?',propertyId:10,is_saved:true});
  const row=f.rows[0], before=JSON.stringify(row);
  fail=true;
  const resumed=await f.call('handleChat',{userMessage:row.userMessage,propertyId:10,concernContext:{chatHistoryId:row.id}});
  assert.equal(resumed.status,500);assert.equal(JSON.stringify(row),before);
  const invalid=await f.call('handleChat',{userMessage:row.userMessage,propertyId:10,concernContext:{chatHistoryId:row.id,concernId:'not-offered'}});
  assert.equal(invalid.status,404);assert.equal(JSON.stringify(row),before);
});


test('multi-home concern question upgrades original home-picker turn with resolved private scope',async()=>{
  const handoff=require('../services/askConcernAccount');
  const f=fixture({...handoff,execute:async(_u,p,q,id,onResult)=>{
    const result={status:'answered',propertyId:p,concernId:'concern-a',assertions:[],assistantReply:'Fresh evidence for selected home'};
    await onResult(result,{LOCK:{UPDATE:'UPDATE'}});return result;
  }});
  const question='What happened about the gutter staining?';
  const initial=await f.call('handleChat',{userMessage:question,is_saved:true});
  assert.equal(initial.data.homeContext.status,'property_required');
  const row=f.rows[0];
  const selected=await f.call('handleChat',{userMessage:question,propertyId:20,homeContext:{chatHistoryId:row.id}});
  assert.equal(selected.status,201);assert.equal(f.rows.length,1);
  assert.equal(row.userMessage,question);assert.equal(row.property_id,20);assert.equal(row.is_saved,true);
  assert.equal(row.evidence_scope.kind,'private');assert.equal(row.evidence_scope.concern,true);
  assert.equal(row.assistantReply,handoff.storedReply);assert.equal(row.action.actionId,'read_property_concern');
  const resumed=await f.call('handleChat',{userMessage:question,propertyId:20,concernContext:{chatHistoryId:row.id,concernId:'concern-a'}});
  assert.equal(resumed.status,201);assert.equal(f.rows.length,1);
});
