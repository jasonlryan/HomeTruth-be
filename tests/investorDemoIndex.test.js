"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const index=require("../scripts/investor-demo/index-demo");

const vector=()=>Array(index.DIMENSIONS).fill(0.01);
const snapshot=(chunks=[{id:"original",text:"Approved shared guidance."}])=>[{id:"a".repeat(64),namespace:"general",name:"Approved guidance",chunks}];
const fixture=(text="Synthetic private observation.")=>({id:9,user_id:1001,name:"survey.pdf",status:"ready",is_active:1,text_content:text,propertyIds:[1001],ai_analysis:{demo_only:true,dataset_id:"maya-demo"},category:null,doc_type:null});

function clients() {
  const stores=new Map(),writes=[],paid=[];
  const q={
    getCollection:async name=>{
      if(!stores.has(name))throw Object.assign(Error("not found"),{status:404});
      return {config:{params:{vectors:{size:index.DIMENSIONS,distance:"Cosine"}}}};
    },
    createCollection:async name=>{writes.push(["create",name]);stores.set(name,new Map());},
    scroll:async(name,{offset=0,limit})=>{
      const rows=[...stores.get(name).values()];
      return {points:structuredClone(rows.slice(offset,offset+limit)),next_page_offset:offset+limit<rows.length?offset+limit:null};
    },
    retrieve:async(name,{ids})=>structuredClone(ids.map(id=>stores.get(name).get(id)).filter(Boolean)),
    upsert:async(name,{points})=>{writes.push(["upsert",name,points.length]);for(const point of points)stores.get(name).set(point.id,structuredClone(point));},
    delete:async(name,{points})=>{writes.push(["delete",name,points.length]);for(const id of points)stores.get(name).delete(id);},
  };
  const embeddings={create:async request=>{paid.push(request);return {model:index.MODEL,data:request.input.map((_,i)=>({index:i,embedding:vector()}))};}};
  const reconcile=async(shared,privateRows=[])=>index.reconcile(q,embeddings,[await index.plan(q,index.SHARED,shared),await index.plan(q,index.PRIVATE,privateRows)]);
  return {q,embeddings,stores,writes,paid,reconcile};
}

test("demo target ignores ambient credentials and rejects default/alternate target crossover",()=>{
  const env={DB_HOST:"127.0.0.1",DB_NAME:"hometruth_investor_demo",DB_USER:"investor_demo",DB_PASSWORD:"private",DB_PORT:"3360"};
  const c=index.configuration("/repo",env,{OPENAI_API_KEY:"never-used",QDRANT_URL:"https://production.invalid"});
  assert.equal(c.key,undefined);assert.equal(c.qdrantUrl,"http://127.0.0.1:6360");
  for(const changed of [{DB_HOST:"localhost"},{DB_HOST:"db.production.invalid"},{DB_NAME:"production"},{DB_USER:"root"},{DB_PORT:"3306"}])assert.throws(()=>index.configuration("/repo",{...env,...changed}));
  const alternate={...env,DB_PORT:"3375",DEMO_DB_PORT:"3375",DEMO_QDRANT_PORT:"6375",COMPOSE_PROJECT_NAME:"hometruth-investor-demo-search-test"};
  assert.throws(()=>index.configuration("/repo",alternate,{}));
  const runtime={COMPOSE_PROJECT_NAME:alternate.COMPOSE_PROJECT_NAME,INVESTOR_DEMO_EMBEDDINGS_KEY:"dedicated"};
  const isolated=index.configuration("/repo",alternate,runtime);
  assert.equal(isolated.db.port,3375);assert.equal(isolated.qdrantUrl,"http://127.0.0.1:6375");assert.equal(isolated.key,"dedicated");
  assert.throws(()=>index.configuration("/repo",alternate,{...runtime,DEMO_QDRANT_PORT:"6360"}));
  assert.equal(index.projectDirectory("/repo","hometruth-investor-demo"),"/repo/.investor-demo");
  assert.equal(index.projectDirectory("/repo",runtime.COMPOSE_PROJECT_NAME),"/repo/.investor-demo/projects/hometruth-investor-demo-search-test");
  assert.throws(()=>index.projectDirectory("/repo","../escape"));
});

test("finite overlap splitting handles short/exact/end-boundary input and rejects non-progress bounds",()=>{
  for(const length of [1,999,1000,1001,1900,1901,10000]){
    const body="x".repeat(length),chunks=index.split(body);
    assert(chunks.every(chunk=>chunk.length>0&&chunk.length<=1000));
    assert.equal(chunks[0]+chunks.slice(1).map(chunk=>chunk.slice(100)).join(""),body);
    assert(chunks.length<=Math.ceil(length/900)+1);
  }
  for(const [size,overlap] of [[100,100],[100,101],[0,0],[10,-1]])assert.throws(()=>index.split("sample",size,overlap));
});

test("source validation rejects private snapshot namespaces, duplicate IDs and noncanonical private records",()=>{
  assert.throws(()=>index.sharedPoints([{...snapshot()[0],namespace:"user_documents"}]));
  assert.throws(()=>index.sharedPoints(snapshot([{id:"same",text:"one"},{id:"same",text:"two"}])));
  for(const changed of [{user_id:1002},{name:"real-owner.pdf"},{propertyIds:[1001,1002]},{status:"processing"},{ai_analysis:{demo_only:false,dataset_id:"maya-demo"}}])assert.throws(()=>index.privatePoints([{...fixture(),...changed}]));
  assert.deepEqual(index.privatePoints([{...fixture(),is_active:0}]),[]);
  assert.equal(index.sharedPoints(snapshot())[0].id,index.sharedPoints(snapshot())[0].id);
  assert.equal(index.privatePoints([fixture()])[0].id,index.privatePoints([fixture("Changed fixture text.")])[0].id);
});

test("repeat indexing is zero-spend and changed fixtures remove only previously managed stale chunks",async()=>{
  const f=clients();
  const first=index.sharedPoints(snapshot([{id:"one",text:"First guidance"},{id:"two",text:"Second guidance"}]));
  const privateFirst=index.privatePoints([fixture("a".repeat(2200))]);
  const initial=await f.reconcile(first,privateFirst);
  assert.equal(initial.embeddingRequests,1);assert.equal(f.paid.length,1);
  const again=await f.reconcile(index.sharedPoints(snapshot([{id:"one",text:"First guidance"},{id:"two",text:"Second guidance"}])),index.privatePoints([fixture("a".repeat(2200))]));
  assert.equal(again.embeddingRequests,0);assert.equal(f.paid.length,1);
  const foreign={id:"foreign",payload:{user_id:1001,property_id:1001,filename:"survey.pdf",text:"Unmanaged same-name source"},vector:vector()};
  f.stores.get(index.PRIVATE).set(foreign.id,foreign);
  const changed=await f.reconcile(index.sharedPoints(snapshot([{id:"one",text:"Revised guidance"}])),index.privatePoints([fixture("Short revised fixture.")]));
  assert.equal(changed.collections[0].deleted,1);assert.equal(changed.collections[1].deleted,2);
  assert.equal(changed.collections[1].unmanagedPoints,1);
  assert(f.stores.get(index.PRIVATE).has("foreign"));
  const removed=await f.reconcile(index.sharedPoints(snapshot([{id:"one",text:"Revised guidance"}])),[]);
  assert.equal(removed.collections[1].deleted,1);assert.equal(removed.collections[1].verifiedChunks,0);
  assert(f.stores.get(index.PRIVATE).has("foreign"));
});

test("only exact canonical legacy points are adopted without paying; colliding unowned IDs fail closed",async()=>{
  const f=clients(),desired=index.sharedPoints(snapshot());
  const legacy=structuredClone(desired[0]);delete legacy.payload.index_owner;legacy.vector=vector();
  f.stores.set(index.SHARED,new Map([[legacy.id,legacy]]));
  const result=await f.reconcile(desired);
  assert.equal(result.embeddingRequests,0);assert.equal(result.collections[0].payloadOnlyUpdated,1);
  assert.equal(f.stores.get(index.SHARED).get(legacy.id).payload.index_owner,index.OWNER);
  const g=clients(),collision=structuredClone(legacy);collision.payload.text="Unexpected foreign text";
  g.stores.set(index.SHARED,new Map([[collision.id,collision]]));
  await assert.rejects(g.reconcile(index.sharedPoints(snapshot())),/collides/);
  assert.equal(g.paid.length,0);assert.equal(g.writes.length,0);
});

test("invalid, incomplete or duplicate-index embeddings never mutate either collection",async()=>{
  for(const response of [{data:[]},{data:[{index:0,embedding:[1]}]},{data:[{index:0,embedding:Array(index.DIMENSIONS).fill(NaN)}]},{data:[{index:0,embedding:Array(index.DIMENSIONS).fill(0)}]}]){
    const f=clients();f.embeddings.create=async()=>({model:index.MODEL,...response});
    await assert.rejects(f.reconcile(index.sharedPoints(snapshot())));
    assert.equal(f.writes.length,0);
  }
  const duplicate=clients();
  duplicate.embeddings.create=async()=>({model:index.MODEL,data:[{index:0,embedding:vector()},{index:0,embedding:vector()}]});
  await assert.rejects(duplicate.reconcile(index.sharedPoints(snapshot([{id:"one",text:"First"},{id:"two",text:"Second"}]))),/Invalid embedding response/);
  assert.equal(duplicate.writes.length,0);
  const wrongModel=clients();
  wrongModel.embeddings.create=async()=>({model:"unexpected-model",data:[{index:0,embedding:vector()}]});
  await assert.rejects(wrongModel.reconcile(index.sharedPoints(snapshot())),/response model/);
  assert.equal(wrongModel.writes.length,0);
});

test("a later paid-response failure leaves both local collections unmodified",async()=>{
  const f=clients();
  const first=f.embeddings.create;
  let requests=0;
  f.embeddings.create=async request=>++requests===1?first(request):{model:index.MODEL,data:[]};
  const chunks=Array.from({length:index.LIMITS.batch+1},(_,i)=>({id:String(i),text:`Approved guidance ${i}`}));
  await assert.rejects(f.reconcile(index.sharedPoints(snapshot(chunks))),/Incomplete/);
  assert.equal(requests,2);assert.equal(f.writes.length,0);
});

test("missing dedicated key and exceeded paid budget fail before requests or writes",async()=>{
  const f=clients(),plan=await index.plan(f.q,index.SHARED,index.sharedPoints(snapshot()));
  await assert.rejects(index.reconcile(f.q,null,[plan]),/INVESTOR_DEMO_EMBEDDINGS_KEY/);
  const oversized={...plan,needed:Array(index.LIMITS.requests*index.LIMITS.batch+1).fill(plan.needed[0])};
  await assert.rejects(index.reconcile(f.q,f.embeddings,[oversized]),/budget/);
  assert.equal(f.paid.length,0);assert.equal(f.writes.length,0);
});

test("wrong vector schema and malformed existing vectors cannot be reported verified",async()=>{
  const f=clients();f.q.getCollection=async()=>({config:{params:{vectors:{size:384,distance:"Cosine"}}}});
  await assert.rejects(index.plan(f.q,index.SHARED,index.sharedPoints(snapshot())),/schema/);
  const g=clients(),desired=index.sharedPoints(snapshot()),bad={...desired[0],vector:[1]};
  g.stores.set(index.SHARED,new Map([[bad.id,bad]]));
  const result=await g.reconcile(desired);
  assert.equal(result.collections[0].embedded,1);
});

test("stored hash alone cannot verify altered payload; metadata-only repair reuses the valid vector",async()=>{
  const f=clients();
  await f.reconcile(index.sharedPoints(snapshot()));
  const store=f.stores.get(index.SHARED),id=[...store.keys()][0];
  store.get(id).payload.title="Altered title with unchanged source hash";
  const repaired=await f.reconcile(index.sharedPoints(snapshot()));
  assert.equal(repaired.embeddingRequests,0);
  assert.equal(repaired.collections[0].payloadOnlyUpdated,1);
  assert.equal(store.get(id).payload.title,"Approved guidance");
  store.get(id).payload.text="Altered source text with unchanged source hash";
  const reembedded=await f.reconcile(index.sharedPoints(snapshot()));
  assert.equal(reembedded.collections[0].embedded,1);
  assert.equal(store.get(id).payload.text,"Approved shared guidance.");
});

test("database source loader locks only canonical fixture records and rejects identity drift without schema writes",async()=>{
  const calls=[];
  const db={execute:async(sql,parameters)=>{
    calls.push([sql,parameters]);
    if(sql.includes("FROM users"))return [[{id:1001,email:"maya.demo@example.invalid",source_ref:"maya-demo:home"}]];
    if(sql.includes("FROM userDocuments"))return [[fixture()]];
    return [[{property_id:1001}]];
  }};
  const documents=await index.loadPrivate(db);
  assert.deepEqual(documents[0].propertyIds,[1001]);
  assert(calls.every(([sql])=>sql.startsWith("SELECT ")&&sql.endsWith("FOR UPDATE")));
  assert.deepEqual(calls[1][1],["survey.pdf","quote.pdf","repair-invoice.pdf","bosch-WAN28281GB.pdf"]);
  await assert.rejects(index.loadPrivate({execute:async()=>[[{id:1001,email:"real-user@example.com",source_ref:"maya-demo:home"}]]}),/identity/);
});

test("database advisory lock is connection scoped and refuses a concurrent writer",async()=>{
  const calls=[];
  await index.acquireLock({execute:async(sql,args)=>{calls.push([sql,args]);return [[{acquired:1}]];}});
  assert.equal(calls[0][0],"SELECT GET_LOCK(?, 0) AS acquired");
  assert.equal(calls[0][1][0],"hometruth-investor-demo:index-v1");
  for(const acquired of [0,null]) await assert.rejects(index.acquireLock({execute:async()=>[[{acquired}]]}),/already running/);
});
