const {ItemError,id}=require('./itemContract');
const handoff=require('./askManualHandoff');

// Chat persistence records navigation intent; the appliance resolver authorizes
// the home, item and evidence on every answer, including a replay.
module.exports=async function resolveConversation({ChatHistory,assistance,userId,homeId,body}) {
  const {chatHistoryId,...payload}=body || {};
  let chat;
  if(chatHistoryId !== undefined) {
    chat=await ChatHistory.findOne({where:{id:id(chatHistoryId),user_id:userId}});
    if(!chat || chat.userMessage !== payload.question || !handoff.offerForStoredReply(chat).actions) {
      throw new ItemError('Appliance conversation not found.',404);
    }
  }
  const result=await assistance.resolve(userId,homeId,payload);
  if(chat && result.itemId) {
    await chat.update({action:handoff.actionForRequest(homeId,{homeId,itemId:result.itemId})});
  }
  return result;
};
