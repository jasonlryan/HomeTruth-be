const sourceQuote = require('./itemSourceQuote');
const ignored = new Set(('how what which when where does this that with from about have your manual please should could would there their they tell instructions instruction machine washing washer dishwasher oven fridge dryer refrigerator freezer appliance programme program setting settings use using work works operate operating clean cleaning can the for and its you my do i a to of in is it on me').split(' '));
const stem = word => word.replace(/(?:ing|es|s)$/,'');
module.exports = function extractiveAnswer(question, source) {
  const unknown=limitations=>({statements:[],limitations});
  // Extraction is deliberately narrower than synthesis: do not resolve negation,
  // alternatives, numeric settings or model-qualified instructions by keyword overlap.
  const model=source.identity?.model;
  const contextualQuestion=require('./applianceNamedScope').removeItemName(question,source.itemName,source.itemRoom);
  const questionWithoutKnownModel=model?contextualQuestion.replace(new RegExp('\\b'+model.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b','gi'),''):contextualQuestion;
  const excluded=new Set([...ignored,...(source.identity?.brand?.toLowerCase().match(/[a-z]{3,}/g)||[])]);
  if(/\b(?:not|never|without|instead|except|versus|vs|temperature|degrees|rpm)\b|\d/i.test(questionWithoutKnownModel))return unknown('This question requires interpretation or a model-specific setting. I have not inferred an answer from a lexical match.');
  const terms=[...new Set((questionWithoutKnownModel.toLowerCase().match(/[a-z]{3,}/g)||[]).filter(word=>!excluded.has(word)).map(stem))];
  if(!terms.length)return unknown('This question needs a more specific task or setting. A general introduction is not an answer.');
  const candidates=(source.sections||[]).filter(section=>{
    const title=section.title.toLowerCase();
    return terms.every(term=>new RegExp('\\b'+term+'[a-z]*\\b').test(title)) &&
      section.text.length>=100&&section.text.length<=4000&&/(?:^|\n)\s*1\s*[.)]/.test(section.text) &&
      !/\b(?:contents|index)\b/i.test(section.title);
  });
  // More than one section is ambiguous; no arbitrary top-scoring paragraph wins.
  if(candidates.length!==1)return unknown('I could not establish one complete, specifically relevant instruction section for this question. I have not guessed an answer.');
  const section=candidates[0],quote=sourceQuote(source.text,section.text);
  if(!quote)return unknown('The supporting section could not be verified against the source text.');
  return {statements:[{quote,sourceId:source.id,page:section.page,heading:section.title}],limitations:'This is the manual’s instruction section, quoted without interpreting model-dependent alternatives. Read its qualifications and safety warnings; no diagnosis or unsupported setting has been inferred.'};
};
