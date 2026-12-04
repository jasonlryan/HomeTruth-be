const {test}=require('node:test');
const assert=require('node:assert/strict');
const resolve=require('../services/applianceConversation');
const {reply}=require('../services/askManualHandoff');
const question='How do I clean the washer drawer?';
const resolved=(homeId=42,itemId=8)=>({actionId:'find_appliance_manual',homeId,itemId,selection:'resolved'});
function fixture(chat) {
  const writes=[],calls=[];
  const row=chat && {id:20,...chat,update:async value=>{writes.push(value);row.action=value.action;}};
  const args={userId:7,homeId:42,body:{chatHistoryId:20,question,itemId:8},
    ChatHistory:{sequelize:{transaction:async fn=>fn({LOCK:{UPDATE:'UPDATE'}})},findOne:async options=>{calls.push(options);return row;}},
    assistance:{resolve:async(...args)=>{calls.push(args);return {status:'ready',itemId:8,question};}}
  };
  return {writes,calls,args,row};
}
test('clarification locks and persists only after authorized resolution and chat owner filtering',async()=>{
  const f=fixture({action:{actionId:'find_appliance_manual'},userMessage:question,assistantReply:'Changed copy'});
  assert.equal((await resolve(f.args)).status,'ready');
  assert.deepEqual(f.calls[0],{where:{id:20,user_id:7}});
  assert.deepEqual(f.calls[1],[7,42,{question,itemId:8}]);
  assert.equal(f.calls[2].lock,'UPDATE');
  assert.deepEqual(f.writes,[{action:resolved()}]);
});
test('legacy null action upgrades; initial mistaken item remains correctable inside its home',async()=>{
  for(const action of [null,{actionId:'find_appliance_manual',homeId:42,itemId:9}]) {
    const f=fixture({action,userMessage:question,assistantReply:reply});
    await resolve(f.args);assert.equal(f.writes[0].action.itemId,8);
  }
});
test('foreign, unrelated and changed-question chats never invoke the resolver',async()=>{
  for(const chat of [null,{action:{actionId:'other'},userMessage:question},
    {action:{actionId:'find_appliance_manual'},userMessage:'Different question'}]) {
    const f=fixture(chat);await assert.rejects(resolve(f.args),error=>error.statusCode===404);
    assert.equal(f.calls.length,1);assert.equal(f.writes.length,0);
  }
});
test('failed permission/evidence checks cannot persist a selected item',async()=>{
  const f=fixture({action:{actionId:'find_appliance_manual'},userMessage:question});
  f.args.assistance.resolve=async()=>{throw Error('Access revoked');};
  await assert.rejects(resolve(f.args),/Access revoked/);assert.equal(f.writes.length,0);
});
test('persisted home cannot be rebound and resolved item cannot be silently replaced',async()=>{
  for(const action of [resolved(43),resolved(42,9)]) {
    const f=fixture({action,userMessage:question});
    await assert.rejects(resolve(f.args),error=>error.statusCode===409 && error.code==='APPLIANCE_CONVERSATION_CONFLICT');
    assert.equal(f.calls.length,1);assert.equal(f.writes.length,0);
  }
});
test('unchanged replay does not update the chat row',async()=>{
  const f=fixture({action:resolved(),userMessage:question});
  await resolve(f.args);assert.equal(f.writes.length,0);
});
test('conflicting concurrent clarification fails under the lock; same choice is idempotent',async()=>{
  for(const concurrentItem of [8,9]) {
    const f=fixture({action:{actionId:'find_appliance_manual',homeId:42},userMessage:question});
    f.args.assistance.resolve=async()=>{f.row.action=resolved(42,concurrentItem);return {status:'ready',itemId:8};};
    if(concurrentItem===8) await resolve(f.args);
    else await assert.rejects(resolve(f.args),error=>error.statusCode===409 && error.code==='APPLIANCE_CONVERSATION_CONFLICT');
    assert.equal(f.writes.length,0);
  }
});

test('MySQL JSON key reordering does not cause a replay update',async()=>{
  const f=fixture({action:{selection:'resolved',itemId:8,homeId:42,actionId:'find_appliance_manual'},userMessage:question});
  await resolve(f.args);assert.equal(f.writes.length,0);
});

test('a new turn may correct stale remembered scope but a resolved prior turn cannot be rebound',async()=>{
 for(const priorResolved of [false,true]) {
  const f=fixture({action:priorResolved?resolved(42,8):{actionId:'find_appliance_manual',homeId:42,itemId:8},userMessage:question});
  f.args.assistance.resolve=async()=>({status:'ready',itemId:9,question});
  if(priorResolved) {
   await assert.rejects(resolve(f.args),error=>error.statusCode===409&&error.code==='APPLIANCE_CONVERSATION_CONFLICT');
   assert.equal(f.writes.length,0);
  } else {
   assert.equal((await resolve(f.args)).itemId,9);assert.deepEqual(f.writes,[{action:resolved(42,9)}]);
  }
 }
});
