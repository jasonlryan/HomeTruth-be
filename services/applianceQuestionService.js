const Joi=require('joi');
const {validate,ItemError}=require('./itemContract');
const {kindFor}=require('./applianceQuestionIntent');
const {isManualRequest}=require('./askManualHandoff');
const {resolveManual}=require('./manufacturerManualLink');
const {download}=require('./applianceManualDownload');
const {domainsFor,isOperatingManual}=require('./applianceManualPolicy');
const extractiveAnswer=require('./applianceExtractiveAnswer');
const {namedItems}=require('./applianceNamedScope');
async function parseManual(buffer) {
  const pages=[];
  const parsed=await require('pdf-parse')(Uint8Array.from(buffer),{max:120,pagerender:async page=>{
    const content=await page.getTextContent({normalizeWhitespace:false,disableCombineTextItems:false});
    const sizes=new Map();
    for(const item of content.items){const size=Math.abs(item.transform[0]);sizes.set(size,(sizes.get(size)||0)+item.str.length);}
    const body=[...sizes].sort((a,b)=>b[1]-a[1])[0]?.[0]||0;
    let y,text='';const headings=[];
    for(const item of content.items){
      if(y!==undefined&&y!==item.transform[5])text+='\n';
      if(Math.abs(item.transform[0])>body*1.12&&item.str.trim().length>3)headings.push({title:item.str.trim(),offset:text.length});
      text+=item.str;y=item.transform[5];
    }
    pages.push({number:page.pageIndex+1,text,headings});return text;
  }});
  if(parsed.numpages>120||parsed.text.length>750000)throw new ItemError('This manual exceeds the bounded reading limit.',422);
  const headings=[];let cursor=0;
  const counts=new Map();for(const page of pages)for(const heading of page.headings)counts.set(heading.title,(counts.get(heading.title)||0)+1);
  for(const page of pages){const start=parsed.text.indexOf(page.text,cursor);if(start<0)continue;cursor=start+page.text.length;
    for(const heading of page.headings)if(counts.get(heading.title)<3){
      const position=start+heading.offset,last=headings[headings.length-1];
      if(last&&last.page===page.number&&!parsed.text.slice(last.end,position).trim()){
        last.title+=' '+heading.title;last.end=position+heading.title.length;
      } else headings.push({...heading,start:position,end:position+heading.title.length,page:page.number});
    }
  }
  const sections=headings.map((heading,index)=>({title:heading.title,page:heading.page,text:parsed.text.slice(heading.start,headings[index+1]?.start||parsed.text.length).trim()}));
  return {text:parsed.text,pages,sections};
}
function validateOfficialText(text,identity) {
  const {model}=identity;
  if (!text?.trim() || text.length>750000) throw new ItemError('The official manual did not provide readable operating text.',422);
  if(isOperatingManual(text,model)) return 'exact_model_in_text';
  // Exact official-product designation may establish a family manual, never a different variant.
  const family=model.toUpperCase().match(/^[A-Z]{2,5}/)?.[0];
  const cover=text.slice(0,1500);
  if(!family || !new RegExp('\\b'+family+'\\s*\\.{2,}').test(cover) ||
    !/\b(?:(?:en)?instruction manual|operating instructions|instructions for use)\b/i.test(cover) ||
    /\b(?:specification|data) sheet\b/i.test(cover)) throw new ItemError('The official file could not be verified as an operating manual for this appliance.',422);
  const variants=cover.match(new RegExp('\\b'+family+'[0-9][A-Z0-9/.-]*','g'))||[];
  if(variants.some(variant=>variant!==model.toUpperCase())) throw new ItemError('The manual identifies a different model or variant.',422);
  return 'official_exact_product_family_manual';
}
async function savedText(doc,parse) {
  if(!doc.file_path)return {text:doc.text_content,sections:[]};
  const fs=require('node:fs/promises');const stat=await fs.stat(doc.file_path);
  if(stat.size>5*1024*1024)return {text:doc.text_content,sections:[]};
  const parsed=await parse(await fs.readFile(doc.file_path));
  if(parsed.text.replace(/\s/g,'')!==doc.text_content.replace(/\s/g,'')) throw new ItemError('The saved source file and reviewed text differ. Check this document before answering.',409);
  return parsed;
}
module.exports=function({items,resolve=resolveManual,fetchPdf=download,parse=parseManual,parseSaved=savedText,answer=extractiveAnswer,fallback=async()=>({status:'unavailable',notice:'No verified readable manufacturer manual is available. No paid search or save has run.'})}) {
  return {async resolve(user,home,payload) {
    validate(Joi.object({question:Joi.string().trim().min(1).max(4000).required(),itemId:Joi.number().integer().positive(),itemSelection:Joi.string().valid('context','explicit'),searchConfirmation:Joi.object({confirmed:Joi.valid(true).required(),requestKey:Joi.string().guid().required(),itemVersion:Joi.number().integer().positive().required()})}).required(),payload);
    const question=payload.question,kind=kindFor(question);
    const appliances=(await items.list(user,home)).filter(item=>item.record.category==='appliance');
    const choices=appliances.filter(item=>!kind || kindFor(item.record.name)===kind);
    let selected=payload.itemId ? appliances.find(item=>item.id===payload.itemId) : null;
    if(payload.itemId && !selected) throw new ItemError('Appliance not found in this home.',404);
    const named=namedItems(question,appliances);
    if(named.length>1 && (payload.itemSelection==='context' || !named.some(item=>item.id===selected?.id))) return {status:'choose_item',question,choices:named.map(item=>({id:item.id,name:item.record.name,room:item.record.room,identity:item.record.identity}))};
    if(named.length===1) {
      if(payload.searchConfirmation && payload.itemId!==named[0].id) throw new ItemError('The appliance changed. Review it before confirming a search.',409);
      selected=named[0];
    }
    if(selected&&kind&&kindFor(selected.record.name)&&kindFor(selected.record.name)!==kind)selected=null;
    if(!selected && kind && choices.length===1) selected=choices[0];
    if(!selected) return {status:'choose_item',question,choices:choices.map(item=>({id:item.id,name:item.record.name,room:item.record.room,identity:item.record.identity}))};
    const item=await items.get(user,home,selected.id),identity={...item.record.identity},version=item.version;
    if(!identity.brand || !identity.model) return {status:'needs_identity',question,itemId:item.id,name:item.record.name};
    const base={question,itemId:item.id,itemVersion:version,name:item.record.name,identity};
    const evidence=item.evidence?.find(link=>link.role==='manual' && link.matchStatus==='user_confirmed' && link.exactModel && link.hasText && link.status==='ready');
    const documentId=evidence?.documentId || item.vaultManual?.documentId;
    let source,saveManual=null,reviewedText=null;
    if(documentId) {
      const doc=await items.document(user,documentId);
      if(!require('./itemSource').readable(doc)) throw new ItemError('The saved manual is no longer readable.',409);
      reviewedText=doc.text_content;
      source={id:'vault:'+doc.id,kind:'vault',documentId:doc.id,title:doc.name,...(await parseSaved(doc,parse)),match:'exact_model_in_text',edition:doc.ai_analysis?.edition || null};
    } else {
      await items.permission(user,home,true);
      const checkCurrent=async()=>{
        const current=await items.get(user,home,item.id);
        if(current.version!==version || current.record.identity.brand!==identity.brand || current.record.identity.model!==identity.model) throw new ItemError('The appliance changed. Ask again to use its current identity.',409);
        await items.permission(user,home,true);
      };
      const readLink=async(link,specialist=false)=>{
        const fetched=await fetchPdf(link.manualUrl,domainsFor(identity.brand));
        let parsed;
        try {parsed=await parse(fetched.buffer);}
        catch(error) {
          // Only unreadable PDF transport/content can be repaired. Bounded reads,
          // explicit policy failures and integrity errors remain hard failures.
          if(error.statusCode)throw error;
          throw Object.assign(new ItemError('The public manual could not be read.',502),{code:'MANUAL_SOURCE_UNAVAILABLE'});
        }
        if(!parsed.text?.trim())throw Object.assign(new ItemError('The public manual has no readable text.',502),{code:'MANUAL_SOURCE_UNAVAILABLE'});
        const match=specialist ? (isOperatingManual(parsed.text,identity.model)?'exact_model_in_text':null) : validateOfficialText(parsed.text,identity);
        if(!match)throw new ItemError('The specialist result did not provide verified exact-model operating instructions.',422);
        return {id:'official:'+identity.model,kind:'official',title:identity.brand+' operating manual',sourceUrl:link.sourceUrl,manualUrl:link.manualUrl,...parsed,match,edition:null,referenceSaveSupported:!specialist};
      };
      const unavailable=error=>error.code==='MANUAL_SOURCE_UNAVAILABLE';
      const registered=item.manufacturerManualLink;
      if(registered) {
        try {source=await readLink(registered);}
        catch(error) {if(!unavailable(error))throw error;}
      }
      if(!source) {
        await checkCurrent();
        let link;
        try {link=await resolve(identity);}
        catch(error) {if(error.statusCode!==502)throw error;}
        // Do not repeatedly fetch the registered URL after it already failed.
        if(link && link.manualUrl!==registered?.manualUrl) {
          try {source=await readLink(link);}
          catch(error) {if(!unavailable(error))throw error;}
        }
      }
      if(!source) {
        await checkCurrent();
        const alternative=await fallback({user,home,item,question,confirmation:payload.searchConfirmation});
        if(!alternative.candidate)return {...base,...alternative};
        source=await readLink({manualUrl:alternative.candidate.url,sourceUrl:alternative.candidate.url},true);
        saveManual={runId:alternative.runId,candidateIndex:alternative.candidateIndex};
      }
    }
    const revalidate=async()=>{
    // Revalidate the principal, item version and private source after network/parse work.
      const current=await items.get(user,home,item.id);
    if(current.version!==version || current.record.identity.brand!==identity.brand || current.record.identity.model!==identity.model) throw new ItemError('The appliance changed. Ask again to use its current identity.',409);
    if(documentId) {
      const stillSelected=current.evidence?.some(link=>link.documentId===documentId&&link.matchStatus==='user_confirmed'&&link.exactModel&&link.hasText&&link.status==='ready') || current.vaultManual?.documentId===documentId;
      const checked=await items.document(user,documentId);
      if(!stillSelected || !require('./itemSource').readable(checked) || checked.text_content!==reviewedText) throw new ItemError('The manual changed. Ask again to check the current evidence.',409);
    } else await items.permission(user,home,true);
    };
    await revalidate();
    const {text,pages,sections,referenceSaveSupported,...citation}=source;
    source.identity=identity;
    source.itemName=item.record.name;
    source.itemRoom=item.record.room;
    const result=isManualRequest(question)?null:await answer(question,source);
    await revalidate();
    return {...base,status:result?.statements.length===0?'unsupported':'ready',source:citation,answer:result,
      saveManual,saveReference:referenceSaveSupported&&!item.manufacturerManualLink?{manualUrl:source.manualUrl,itemVersion:version}:null,
      notice:source.match==='official_exact_product_family_manual'?'The exact official product page designates this family manual. The PDF labels the family, not the complete model; variant-specific settings remain unverified.':'Exact model verified in the readable manual. Latest edition unverified.'};
  }};
};
module.exports.validateOfficialText=validateOfficialText;

module.exports.parseManual=parseManual;
