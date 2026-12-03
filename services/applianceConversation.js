const {ItemError,id}=require('./itemContract');
const {isDeepStrictEqual}=require('node:util');
const handoff=require('./askManualHandoff');
const conflict=()=>Object.assign(new ItemError('The appliance conversation changed. Reload it before continuing.',409),{code:'APPLIANCE_CONVERSATION_CONFLICT'});
const same=(left,right)=>isDeepStrictEqual(left ?? null,right ?? null);

function checkChat(chat,userQuestion,homeId,itemId) {
  if(!chat || chat.userMessage !== userQuestion || !handoff.offerForStoredReply(chat).actions) {
    throw new ItemError('Appliance conversation not found.',404);
  }
  if(chat.action?.homeId && String(chat.action.homeId)!==String(homeId)) throw conflict();
  if(chat.action?.selection==='resolved' && itemId !== undefined &&
    String(chat.action.itemId)!==String(itemId)) throw conflict();
}

// Resolve evidence outside the lock, then compare the original action under a
// short row lock so conflicting tabs cannot silently replace a clarification.
module.exports=async function resolveConversation({ChatHistory,assistance,userId,homeId,body}) {
  const {chatHistoryId,...payload}=body || {};
  let chat,originalAction;
  if(chatHistoryId !== undefined) {
    chat=await ChatHistory.findOne({where:{id:id(chatHistoryId),user_id:userId}});
    checkChat(chat,payload.question,homeId,payload.itemId);
    originalAction=chat.action;
  }
  const result=await assistance.resolve(userId,homeId,payload);
  if(chat && result.itemId) {
    const next={...handoff.actionForRequest(homeId,{homeId,itemId:result.itemId}),selection:'resolved'};
    await ChatHistory.sequelize.transaction(async transaction=>{
      const current=await ChatHistory.findOne({where:{id:chat.id,user_id:userId},transaction,lock:transaction.LOCK.UPDATE});
      checkChat(current,payload.question,homeId,result.itemId);
      if(same(current.action,next)) return;
      if(!same(current.action,originalAction)) throw conflict();
      await current.update({action:next},{transaction});
    });
  }
  return result;
};
