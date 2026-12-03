const actionId = 'read_survey_findings';
const reply = 'Log in or register so HomeTruth can check your home’s survey and show findings with their sources.';
function isSurveyRequest(message) {
  if (typeof message !== 'string') return false;
  const text = message.trim().toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
  if (!/\b(?:my|our|the) (?:home |house |property |building |structural )?survey\b/.test(text)) return false;
  if (/\b(?:dont|do not|example|sample|customer|market|opinion|satisfaction)\b/.test(text)) return false;
  if (/\b(?:my|our) (?:home |house |property |building |structural )?survey\b/.test(text)) return true;
  return /\b(?:what|which)\b.*\bsurvey\b.*\b(?:flag|find|say|identify|highlight|recommend|report|reveal|show|raise)/.test(text) ||
    /^(?:(?:please|can you|could you) )?(?:read|summarise|summarize|explain|show|check)\b.*\bsurvey\b/.test(text) ||
    /\bsurvey\b.*\b(?:findings|defects|issues|problems|risks|recommendations)\b/.test(text);
}
function actionForRequest(result) {
  return {actionId, ...(result ? {
    ...(result.propertyId ? {propertyId:result.propertyId} : {}),
    ...(result.documentId ? {documentId:result.documentId} : {})} : {})};
}
function offerForStoredReply(chat) {
  return chat.action?.actionId === actionId ? {actions:[chat.action]} : {};
}
function isTopicalRequest(message) {
  return /\b(?:about|regarding|concerning|on the|roof|damp|subsidence|cracks|electrics|asbestos)\b/i.test(message);
}
module.exports = {actionId, reply, isSurveyRequest, isTopicalRequest, actionForRequest, offerForStoredReply};
