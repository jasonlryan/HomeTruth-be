const {test}=require('node:test');
const assert=require('node:assert/strict');
const resolve=require('../services/applianceConversation');
const {reply}=require('../services/askManualHandoff');
const question='How do I clean the washer drawer?';
function fixture(chat) {
  const writes=[],calls=[];
  return {writes,calls,args:{userId:7,homeId:42,body:{chatHistoryId:20,question,itemId:8},
    ChatHistory:{findOne:async options=>{calls.push(options);return chat && {...chat,update:async value=>writes.push(value)};}},
    assistance:{resolve:async(...args)=>{calls.push(args);return {status:'ready',itemId:8,question};}}
  }};
}
test('clarified item persists only after authorized resolution and chat owner filtering',async()=>{
  const f=fixture({action:{actionId:'find_appliance_manual'},userMessage:question,assistantReply:'Changed copy'});
  assert.equal((await resolve(f.args)).status,'ready');
  assert.deepEqual(f.calls[0],{where:{id:20,user_id:7}});
  assert.deepEqual(f.calls[1],[7,42,{question,itemId:8}]);
  assert.deepEqual(f.writes,[{action:{actionId:'find_appliance_manual',homeId:42,itemId:8}}]);
});
test('legacy null action can be upgraded without changing the original question',async()=>{
  const f=fixture({action:null,userMessage:question,assistantReply:reply});
  await resolve(f.args);assert.equal(f.writes[0].action.itemId,8);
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
