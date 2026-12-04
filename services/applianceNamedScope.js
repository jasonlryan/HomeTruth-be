// Names and complete models identify only records already accessible in this home.
const {kindFor,withoutApplianceKind}=require('./applianceQuestionIntent');
const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
const withoutRoom = value => normalize(value).replace(/\broom\b/g, '').replace(/\s+/g, ' ').trim();
function mentions(question, phrase) {
  return Boolean(phrase) && (' ' + question + ' ').includes(' ' + phrase + ' ');
}
function names(item) {
  const name=normalize(item.record.name);
  return [...new Set([name,withoutRoom(name)])].filter(Boolean);
}
function qualifiers(item) {
  return [...new Set([withoutRoom(withoutApplianceKind(item.record.name)),withoutRoom(item.record.room)])].filter(Boolean);
}
function namedItems(question, appliances) {
  const text=normalize(question),shortText=withoutRoom(question);
  return appliances.filter(item=>mentions(text,normalize(item.record.identity?.model)) ||
    names(item).some(name=>mentions(text,name)||mentions(shortText,name)) ||
    (kindFor(question) && kindFor(question)===kindFor(item.record.name) && qualifiers(item).some(name=>mentions(shortText,name))));
}
function removeItemName(question, itemName, itemRoom) {
  let text=String(question);
  for(const name of names({record:{name:itemName}}).sort((a,b)=>b.length-a.length)) {
    text=text.replace(new RegExp('\\b'+name.split(' ').join('\\s+')+'\\b','gi'),' ');
  }
  const qualified=qualifiers({record:{name:itemName,room:itemRoom}});
  if(kindFor(question)===kindFor(itemName) && qualified.some(name=>mentions(withoutRoom(question),name))) {
    for(const name of qualified) text=text.replace(new RegExp('\\b'+name.split(' ').join('\\s+')+'\\b','gi'),' ');
    text=withoutApplianceKind(text).replace(/\broom\b/gi,' ');
  }
  return text;
}
module.exports={namedItems,removeItemName};
