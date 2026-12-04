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

const unavailableSource=()=>Object.assign(Error('Public source unavailable'),{code:'MANUAL_SOURCE_UNAVAILABLE'});
test('stale registered public source advances to a verified official replacement without writes',async()=>{
 const stale={...link,manualUrl:'https://media3.bsh-group.com/Documents/old.pdf'};
 const downloads=[];let fallbackCalls=0;
 const f=fixture({fetchPdf:async url=>{downloads.push(url);if(url===stale.manualUrl)throw unavailableSource();return {buffer:Buffer.from('%PDF-')};},fallback:async()=>{fallbackCalls++;throw Error('Unexpected specialist');}});
 f.item.manufacturerManualLink=stale;const before=JSON.stringify(f.item);
 const result=await f.service.resolve(7,8,{question});
 assert.equal(result.status,'ready');assert.equal(result.source.manualUrl,link.manualUrl);
 assert.ok(text.includes(result.answer.statements[0].quote));assert.equal(result.question,question);
 assert.deepEqual(downloads,[stale.manualUrl,link.manualUrl]);assert.equal(fallbackCalls,0);assert.equal(JSON.stringify(f.item),before);
});
test('unreadable registered PDF can recover through the verified resolver',async()=>{
 for(const unreadable of [()=>{throw Error('Malformed PDF');},()=>({text:'  '})]) {
  let parses=0;const f=fixture({parse:async()=>++parses===1?unreadable():{text,sections:[{title:'Detergent drawer',text,page:32}]}});
  f.item.manufacturerManualLink={...link,manualUrl:'https://media3.bsh-group.com/Documents/old.pdf'};
  assert.equal((await f.service.resolve(7,8,{question})).status,'ready');assert.equal(parses,2);
 }
});
test('exhausted public sources hand off once with original confirmation and never repeat the same URL',async()=>{
 const confirmation={confirmed:true,requestKey:'11111111-1111-4111-8111-111111111111',itemVersion:1};
 for(const searchConfirmation of [undefined,confirmation]) {
  let downloads=0,offers=0;const f=fixture({fetchPdf:async()=>{downloads++;throw unavailableSource();},fallback:async args=>{offers++;assert.equal(args.question,question);assert.deepEqual(args.confirmation,searchConfirmation);return {status:'needs_search_confirmation',notice:'No readable manual was found.'};}});
  f.item.manufacturerManualLink=link;
  const result=await f.service.resolve(7,8,{question,...(searchConfirmation?{searchConfirmation}:{})});
  assert.equal(result.status,'needs_search_confirmation');assert.equal(downloads,1);assert.equal(offers,1);
 }
});
test('different-model, non-operating and bounded source failures never broaden into another search',async()=>{
 for(const parse of [async()=>({text:text.replace('WAN...','WAN99999GB')}),async()=>({text:text.replace('Instruction Manual','Product data sheet')}),async()=>{throw Object.assign(Error('Bound exceeded'),{statusCode:422});}]) {
  let next=0;const f=fixture({parse,resolve:async()=>{next++;return link;},fallback:async()=>{next++;}});f.item.manufacturerManualLink=link;
  await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:422});assert.equal(next,0);
 }
});
test('denied public source failures remain hard failures',async()=>{
 let next=0;const f=fixture({fetchPdf:async()=>{throw Object.assign(Error('Denied'),{statusCode:403});},resolve:async()=>{next++;return link;},fallback:async()=>{next++;}});f.item.manufacturerManualLink=link;
 await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:403});assert.equal(next,0);
});
test('item revision and permission are rechecked before recovering or offering specialist search',async()=>{
 for(const changed of ['version','permission']) {
  let next=0;const f=fixture({fetchPdf:async()=>{if(changed==='version')f.item.version++;else f.items.permission=async()=>{throw Object.assign(Error('Revoked'),{statusCode:403});};throw unavailableSource();},resolve:async()=>{next++;return link;},fallback:async()=>{next++;}});f.item.manufacturerManualLink=link;
  await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:changed==='version'?409:403});assert.equal(next,0);
 }
});
test('private source integrity mismatch never starts public recovery',async()=>{
 const f=fixture({parseSaved:async()=>{throw Object.assign(Error('Saved source changed'),{statusCode:409});}});
 f.item.evidence=[{role:'manual',matchStatus:'user_confirmed',exactModel:true,hasText:true,status:'ready',documentId:4}];
 await assert.rejects(f.service.resolve(7,8,{question}),{statusCode:409});assert.deepEqual(f.calls,[]);
});
test('confirmed recovery reads and verifies specialist PDF before answering and keeps saving optional',async()=>{
 const exact=text.replace('WAN...','WAN28201GB');let downloads=0,offers=0;
 const confirmation={confirmed:true,requestKey:'11111111-1111-4111-8111-111111111111',itemVersion:1};
 const f=fixture({resolve:async()=>null,fetchPdf:async()=>{if(++downloads===1)throw unavailableSource();return {buffer:Buffer.from('%PDF-')};},parse:async()=>({text:exact,sections:[{title:'Detergent drawer',text:exact,page:32}]}),fallback:async args=>{offers++;assert.deepEqual(args.confirmation,confirmation);return {candidate:{url:link.manualUrl},runId:7,candidateIndex:2};}});
 f.item.manufacturerManualLink={...link,manualUrl:'https://media3.bsh-group.com/Documents/old.pdf'};const before=JSON.stringify(f.item);
 const result=await f.service.resolve(7,8,{question,searchConfirmation:confirmation});
 assert.equal(result.status,'ready');assert.equal(result.source.match,'exact_model_in_text');assert.equal(result.source.manualUrl,link.manualUrl);assert.deepEqual(result.saveManual,{runId:7,candidateIndex:2});assert.equal(result.saveReference,null);assert.equal(JSON.stringify(f.item),before);assert.equal(offers,1);assert.equal(downloads,2);
});

function twoWashers(overrides={}) {
 const f=fixture(overrides),utility=f.item;
 utility.record.name='Utility room washing machine';
 const kitchen={...row(),id:1,record:{...row().record,name:'Kitchen washing machine',identity:{brand:'Bosch',model:'WAN28281GB'}}};
 f.items.list=async()=>[kitchen,utility];
 f.items.get=async(_user,_home,id)=>[kitchen,utility].find(item=>item.id===id);
 return {...f,kitchen,utility};
}
test('explicit accessible item name or exact model overrides remembered washer and preserves the original task',async()=>{
 for(const question of ['How do I clean the detergent drawer on my Utility room washing machine?',
  'How do I clean the detergent drawer on my Utility washing machine?',
  'How do I clean the detergent drawer on my Utility washer?',
  'How do I clean the detergent drawer on the washing machine in the utility room?',
  'How do I clean the detergent drawer on my Bosch WAN28201GB?']) {
  const f=twoWashers();const result=await f.service.resolve(7,8,{itemId:1,question});
  assert.equal(result.itemId,2);assert.equal(result.status,'ready');assert.equal(result.question,question);
  assert.equal(result.source.manualUrl,link.manualUrl);assert.ok(result.answer.statements[0].quote.includes('Clean the detergent drawer'));
 }
});
test('pronoun follow-up keeps its scoped item while two explicit matches require clarification without lookup',async()=>{
 const f=twoWashers();
 assert.equal((await f.service.resolve(7,8,{itemId:2,question:'How do I clean the detergent drawer?'})).itemId,2);
 f.calls.length=0;
 const both='Get the manual for my Kitchen washing machine and Utility washing machine';
 const result=await f.service.resolve(7,8,{question:both});
 assert.equal(result.status,'choose_item');assert.deepEqual(result.choices.map(item=>item.id),[1,2]);assert.deepEqual(f.calls,[]);
 assert.equal((await f.service.resolve(7,8,{itemId:2,question:both})).itemId,2);
});
test('an explicit switch never carries a previous appliance paid confirmation or admits an inaccessible item',async()=>{
 const f=twoWashers();
 const searchConfirmation={confirmed:true,requestKey:'11111111-1111-4111-8111-111111111111',itemVersion:1};
 await assert.rejects(f.service.resolve(7,8,{itemId:1,question:'Find the Utility washing machine manual',searchConfirmation}),{statusCode:409});
 assert.deepEqual(f.calls,[]);
 f.items.list=async()=>[f.kitchen];
 await assert.rejects(f.service.resolve(7,8,{itemId:2,question:'Get my Utility washing machine manual'}),{statusCode:404});
 assert.deepEqual(f.calls,[]);
});
test('literal manual request returns source with no instruction synthesis or automatic save',async()=>{
 const f=twoWashers({answer:async()=>{throw Error('Manual request must not synthesise');}});
 const result=await f.service.resolve(7,8,{itemId:1,question:'Get me the Utility washing machine manual'});
 assert.equal(result.itemId,2);assert.equal(result.status,'ready');assert.equal(result.answer,null);
 assert.equal(result.source.manualUrl,link.manualUrl);assert.equal(result.saveReference.manualUrl,link.manualUrl);
});

test('a stale third appliance never wins over two explicitly named accessible peers',async()=>{
 const f=twoWashers(),third={...row(),id:3,record:{...row().record,name:'Garage washing machine',identity:{brand:'Bosch',model:'WAN99999GB'}}};
 f.items.list=async()=>[f.kitchen,f.utility,third];
 const question='Get the manual for my Kitchen washing machine and Utility washing machine';
 const result=await f.service.resolve(7,8,{itemId:3,question});
 assert.equal(result.status,'choose_item');assert.deepEqual(result.choices.map(item=>item.id),[1,2]);assert.deepEqual(f.calls,[]);
 assert.equal((await f.service.resolve(7,8,{itemId:2,question})).itemId,2);
});

test('ambient hints clarify multiply named peers while explicit and legacy picks resume the same question',async()=>{
 const f=twoWashers(),question='Get the manual for my Kitchen washing machine and Utility washing machine';
 const ambiguous=await f.service.resolve(7,8,{itemId:1,itemSelection:'context',question});
 assert.equal(ambiguous.status,'choose_item');assert.deepEqual(ambiguous.choices.map(item=>item.id),[1,2]);assert.deepEqual(f.calls,[]);
 for(const itemSelection of ['explicit',undefined]) {
  const result=await f.service.resolve(7,8,{itemId:2,...(itemSelection?{itemSelection}:{}),question});
  assert.equal(result.itemId,2);assert.equal(result.status,'ready');
 }
});

test('qualified kind synonyms retain ambiguity when two accessible washers share the room',async()=>{
 const f=twoWashers();f.kitchen.record.name='Utility spare washing machine';f.kitchen.record.room='Utility room';
 const result=await f.service.resolve(7,8,{question:'Get the manual for the washer in the utility room',itemId:1,itemSelection:'context'});
 assert.equal(result.status,'choose_item');assert.deepEqual(result.choices.map(item=>item.id),[1,2]);assert.deepEqual(f.calls,[]);
});

test('a recorded room also scopes a generically named washer and remains context for extraction',async()=>{
 const f=twoWashers();f.utility.record.name='Washing machine';f.utility.record.room='Utility room';
 const result=await f.service.resolve(7,8,{question:'How do I clean the detergent drawer on the washer in the utility room?',itemId:1,itemSelection:'context'});
 assert.equal(result.itemId,2);assert.equal(result.status,'ready');assert.equal(result.answer.statements.length,1);
});
