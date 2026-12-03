const actionId = 'read_survey_findings';
const signedInReply = 'HomeTruth can check the survey findings for this home.';
const reply = 'Log in or register so HomeTruth can check your home’s survey and show findings with their sources.';
function isSurveyRequest(message) {
  if (typeof message !== 'string') return false;
  const text = message.trim().toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
  if (!/\b(?:my|our|the) (?:home |house |property |building |structural )?survey\b/.test(text)) return false;
  if (/\b(?:customer|market|opinion|satisfaction|employee) survey\b/.test(text)) return false;
  return true; // A personal property survey mention always stays on the private path.

}
function isFindingsRequest(message) {
  return !/\b(?:upload|delete|remove|download|open|send|share|attach|replace)\b/i.test(message) &&
    !/\bshow (?:me )?(?:my|our|the) survey[?!.]*$/i.test(message.trim());
}
function actionForRequest(result) {
  return {actionId, ...(result ? {
    ...(result.propertyId ? {propertyId:result.propertyId} : {}),
    ...(result.documentId ? {documentId:result.documentId} : {})} : {})};
}
function offerForStoredReply(chat) {
  return chat.action?.actionId === actionId ? {actions:[chat.action]} : {};
}
function storedReply(chat) {
  return chat.action?.actionId === actionId ? signedInReply : chat.assistantReply;
}
function isTopicalRequest(message) {
  return /\b(?:about|regarding|concerning|on the|roof|damp|subsidence|cracks|electrics|asbestos)\b/i.test(message);
}
module.exports = {actionId, reply, signedInReply, storedReply, isSurveyRequest, isTopicalRequest, isFindingsRequest, actionForRequest, offerForStoredReply};
