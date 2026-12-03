const test=require('node:test'),assert=require('node:assert/strict');
const create=require('../services/applianceQuestionService');
const {isApplianceQuestion}=require('../services/applianceQuestionIntent');
const text='Instruction Manual\nWashing machine\nWAN...\n\nDetergent drawer\n1.Pull out the detergent drawer. Press down the insert and remove the drawer completely.\n2.Clean the detergent drawer with water and a brush. Dry the drawer and insert.\nPush the drawer back into place.';
const row=()=>({id:2,version:1,record:{name:'Utility washing machine',category:'appliance',identity:{brand:'Bosch',model:'WAN28201GB'}},evidence:[]});
const link={brand:'Bosch',model:'WAN28201GB',sourceUrl:'https://www.bosch-home.co.uk/en/product/WAN28201GB',manualUrl:'https://media3.bsh-group.com/Documents/9001441974_A.pdf'};
function fixture(overrides={}) {
 const item=row(),calls=[];let reads=0;
 const items={list:async()=>[item],get:async()=>{reads++;return item;},permission:async()=>{},document:async()=>({id:4,name:'manual.pdf',status:'ready',text_content:text})};
 const service=create({items,resolve:async()=>{calls.push('resolve');return link;},fetchPdf:async()=>{calls.push('download');return {buffer:Buffer.from('%PDF-')};},parse:async()=>({text,pages:[{number:32,text}],sections:[{title:'Detergent drawer',text,page:32}]}),parseSaved:async()=>({text,sections:[{title:'Detergent drawer',text,page:32}]}),...overrides});
 return {service,item,items,calls,reads:()=>reads};
}
const question='How do I clean the detergent drawer of my washing machine?';
test('narrow appliance task handoff excludes unrelated Ask',()=>{
 assert.equal(isApplianceQuestion(question),true);
 for(const q of ['How much does a washing machine cost?','Which mortgage setting should I use?','What does this survey say?','Find a manual transmission car'])assert.equal(isApplianceQuestion(q),false,q);
});
test('original task survives genuine appliance ambiguity with no lookup',async()=>{
 const f=fixture();f.items.list=async()=>[f.item,{...f.item,id:3}];
 const result=await f.service.resolve(7,8,{question});
 assert.equal(result.status,'choose_item');assert.equal(result.question,question);assert.equal(result.choices.length,2);assert.deepEqual(f.calls,[]);
});
test('reviewed private manual answers directly with exact passage and no external lookup',async()=>{
 const f=fixture();f.item.evidence=[{role:'manual',matchStatus:'user_confirmed',exactModel:true,hasText:true,status:'ready',documentId:4}];
 const result=await f.service.resolve(7,8,{question});
 assert.equal(result.status,'ready');assert.equal(result.source.documentId,4);assert.ok(result.answer.statements[0].quote.includes('Clean the detergent drawer'));assert.ok(text.includes(result.answer.statements[0].quote));assert.deepEqual(f.calls,[]);assert.equal(result.saveReference,null);
});
test('missing manual automatically resolves, reads transiently and cites family provenance without saving',async()=>{
 const f=fixture();const before=JSON.stringify(f.item);
 const result=await f.service.resolve(7,8,{question});
 assert.equal(result.status,'ready');assert.equal(result.source.match,'official_exact_product_family_manual');assert.equal(result.source.manualUrl,link.manualUrl);assert.equal(result.answer.statements[0].page,32);assert.ok(text.includes(result.answer.statements[0].quote));assert.equal(JSON.stringify(f.item),before);assert.deepEqual(f.calls,['resolve','download']);assert.equal(result.saveReference.manualUrl,link.manualUrl);assert.equal(result.source.text,undefined);
});
test('different variant or product sheet cannot support an answer',async()=>{
 for(const content of [text.replace('WAN...','WAN99999GB'),text.replace('Instruction Manual','Product data sheet')]){
 const f=fixture({parse:async()=>({text:content})});await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:422});}
});
test('read-only permission prevents missing-source lookup before network work',async()=>{
 const f=fixture();f.items.permission=async()=>{throw Object.assign(Error('Denied'),{statusCode:403});};
 await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:403});assert.deepEqual(f.calls,[]);
});
test('missing identity preserves original question and never guesses',async()=>{
 const f=fixture();f.item.record.identity.model='';const result=await f.service.resolve(7,8,{question});assert.equal(result.status,'needs_identity');assert.equal(result.question,question);assert.deepEqual(f.calls,[]);
});
test('changed item after transient lookup invalidates answer',async()=>{
 const f=fixture({parse:async()=>{f.item.version++;return {text};}});
 await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:409});
});
test('unsupported task and unavailable source fail honestly without fallback spend',async()=>{
 const f=fixture();const result=await f.service.resolve(7,8,{question:'Which quantum setting should I use on my washing machine?'});assert.equal(result.status,'unsupported');assert.equal(result.answer.statements.length,0);
 const unavailable=fixture({resolve:async()=>null});assert.equal((await unavailable.service.resolve(7,8,{question})).status,'unavailable');assert.deepEqual(unavailable.calls,[]);
});

test('extractive answer rejects negated, unsupported and variant-specific setting questions',()=>{
 const extract=require('../services/applianceExtractiveAnswer');const source={id:'test',text,sections:[{title:'Detergent drawer',text,page:32}]};
 for(const q of ['Should I not clean the detergent drawer?','How do I clean the detergent drawer without water?','What temperature is used for detergent drawer cleaning?','Can I use setting 90 to clean the detergent drawer?'])assert.equal(extract(q,source).statements.length,0,q);
 assert.equal(extract(question,{...source,sections:[{title:'General introduction',text,page:1}]}).statements.length,0);
 assert.equal(extract(question,{...source,sections:[...source.sections,...source.sections]}).statements.length,0);
});

test('scoped appliance follow-up need not repeat the appliance noun',()=>{
 assert.equal(isApplianceQuestion('How do I clean the drawer?',true),true);
 assert.equal(isApplianceQuestion('How do I clean the drawer?'),false);
 assert.equal(require('../services/askManualHandoff').offerForStoredReply({userMessage:'How do I clean the drawer?',assistantReply:require('../services/askManualHandoff').reply}).actions[0].actionId,'find_appliance_manual');
});

test('source removal or text change during answering invalidates private evidence',async()=>{
 const f=fixture();f.item.evidence=[{role:'manual',matchStatus:'user_confirmed',exactModel:true,hasText:true,status:'ready',documentId:4}];
 let documents=0;f.items.document=async()=>({id:4,status:'ready',text_content:++documents===1?text:text+' altered'});
 await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:409});
});
test('specialist snippets cannot answer without strict full-PDF verification',async()=>{
 let fallbackCalls=0;const f=fixture({resolve:async()=>null,fallback:async()=>{fallbackCalls++;return {candidate:{url:link.manualUrl},runId:1,candidateIndex:0};}});
 await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:422});assert.equal(fallbackCalls,1);
});

test('PDF whitespace layout differences retain reviewed DB snapshot; source edits still invalidate',async()=>{
 const f=fixture({parseSaved:async()=>({text:text.replace(/\n/g,' '),sections:[{title:'Detergent drawer',text,page:32}]})});
 f.item.evidence=[{role:'manual',matchStatus:'user_confirmed',exactModel:true,hasText:true,status:'ready',documentId:4}];
 assert.equal((await f.service.resolve(7,8,{question})).status,'ready');
});
test('revoked source access during asynchronous answer production blocks release',async()=>{
 const f=fixture({answer:async()=>{f.items.get=async()=>{throw Object.assign(Error('Access revoked'),{statusCode:403});};return {statements:[{quote:'support'}]};}});
 f.item.evidence=[{role:'manual',matchStatus:'user_confirmed',exactModel:true,hasText:true,status:'ready',documentId:4}];
 await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:403});
});

test('known brand/model identity is context, while a different numbered variant stays unsupported',()=>{
 const extract=require('../services/applianceExtractiveAnswer');const source={id:'test',identity:{brand:'Bosch',model:'WAN28201GB'},text,sections:[{title:'Detergent drawer',text,page:32}]};
 assert.equal(extract('How do I clean the detergent drawer of my Bosch WAN28201GB?',source).statements.length,1);
 assert.equal(extract('How do I clean the detergent drawer of my Bosch WAN99999GB?',source).statements.length,0);
});
