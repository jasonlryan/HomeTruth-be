const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const vm = require('node:vm');
const { assertDemoTarget } = require('../scripts/investor-demo/target');
const base = { DB_HOST:'127.0.0.1', DB_NAME:'hometruth_investor_demo', DB_USER:'investor_demo', DB_PORT:'3360', DB_PASSWORD:'synthetic' };
const alternate = { ...base, DB_PORT:'3385', DEMO_DB_PORT:'3385', COMPOSE_PROJECT_NAME:'hometruth-investor-demo-kan45' };
test('demo target requires explicit matching alternate namespace and port', () => {
  assert.doesNotThrow(() => assertDemoTarget(base));
  assert.doesNotThrow(() => assertDemoTarget(alternate));
  for (const patch of [{COMPOSE_PROJECT_NAME:'unrelated-stack'}, {DB_PORT:'3360'}, {DEMO_DB_PORT:'6360',DB_PORT:'6360'}, {DB_HOST:'remote'}, {DB_USER:'root'}]) {
    assert.throws(() => assertDemoTarget({...alternate,...patch}));
  }
});
test('shell rejects unrelated reset projects, reserved ports and port collisions', () => {
  const check = patch => spawnSync('bash', ['-c', 'source scripts/investor-demo/demo-env.sh; validate_demo_ports'], {
    cwd:require('node:path').join(__dirname,'..'), encoding:'utf8', env:{...process.env, COMPOSE_PROJECT_NAME:'hometruth-investor-demo-kan45',DEMO_DB_PORT:'3385',DEMO_QDRANT_PORT:'6385',DEMO_API_PORT:'8385',...patch}
  });
  assert.equal(check({}).status,0);
  for (const patch of [{COMPOSE_PROJECT_NAME:'unrelated'}, {DEMO_DB_PORT:'3360'}, {DEMO_QDRANT_PORT:'8360'}, {DEMO_API_PORT:'6360'}, {DEMO_API_PORT:'3385'}, {DEMO_QDRANT_PORT:'3385'}, {DEMO_DB_PORT:'80'}, {DEMO_DB_PORT:'03360'}]) {
    assert.notEqual(check(patch).status,0);
  }
});
test('embedding client uses separate credential without changing the generative credential', async () => {
  for (const dedicated of [undefined,'embeddings-only-synthetic']) {
    let key;
    const sandbox = {module:{exports:{}},process:{env:dedicated ? {OPENAI_EMBEDDINGS_API_KEY:dedicated} : {}}, console,
      require:name => name==='openai' ? class { constructor(config){key=config.apiKey;this.embeddings={create:async()=>({data:[{embedding:[1,2]}]})};} } : {ai:{OpenAIKey:'generation-synthetic'}}};
    vm.runInNewContext(fs.readFileSync(require.resolve('../services/openaiEmbeddingService'),'utf8'),sandbox);
    await sandbox.module.exports.generateEmbedding('synthetic text');
    assert.equal(key,dedicated || 'generation-synthetic');
  }
});

const {projectDirectory} = require('../scripts/investor-demo/project-state');
test('knowledge state never falls back from an alternate project to default', () => {
  assert.equal(projectDirectory('/demo'),'/demo/.investor-demo');
  assert.equal(projectDirectory('/demo','hometruth-investor-demo'),'/demo/.investor-demo');
  assert.equal(projectDirectory('/demo','hometruth-investor-demo-kan45'),'/demo/.investor-demo/projects/hometruth-investor-demo-kan45');
  assert.throws(()=>projectDirectory('/demo','../default'));
  assert.throws(()=>projectDirectory('/demo','unrelated'));
});

test('admin knowledge validates alternate database identity and reads only its snapshot', async () => {
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname,'../routes/admin/investorDemoRoutes.js'),'utf8');
  function fixture(patch = {}, missing = false, environment = alternate) {
    const middleware = [], routes = new Map(), reads = [];
    const config = {database:base.DB_NAME,username:base.DB_USER,host:base.DB_HOST,port:3385,password:'synthetic',...patch};
    const router = {use:(...handlers)=>middleware.push(...handlers),get:(name,handler)=>routes.set(name,handler)};
    const sandbox = {module:{exports:{}},__dirname:path.join(__dirname,'../routes/admin'),process:{env:environment},
      require:name=> {
        if(name==='express')return {Router:()=>router};
        if(name==='sequelize')return {QueryTypes:{SELECT:'select'}};
        if(name==='../../config/database')return {config};
        if(name==='../../Middleware/authMiddleware')return ()=>{};
        if(name==='../../Middleware/checkRole')return ()=>()=>{};
        if(name==='../../scripts/investor-demo/target')return {assertDemoTarget};
        if(name==='../../scripts/investor-demo/project-state')return {projectDirectory};
        if(name==='node:path')return path;
        if(name==='node:fs/promises')return {stat:async file=>{reads.push(file);if(missing)throw Object.assign(Error('missing'),{code:'ENOENT'});return {mtimeMs:1}},readFile:async file=>{reads.push(file);return JSON.stringify([{id:'alternate',name:'Alternate-only knowledge',namespace:'general',chunks:[{text:'synthetic'}]}]);}};
        throw Error('Unexpected dependency '+name);
      }};
    vm.runInNewContext(source,sandbox);
    const response = {status:null,body:null,sendStatus(code){this.status=code;},json(body){this.body=body;}};
    return {middleware,routes,reads,response};
  }
  const valid=fixture();let allowed=false;
  valid.middleware[0]({},valid.response,()=>{allowed=true});assert.equal(allowed,true);
  await valid.routes.get('/knowledge')({query:{}},valid.response,error=>{throw error;});
  assert.equal(valid.response.body.data.records[0].name,'Alternate-only knowledge');
  assert(valid.reads.every(file=>file.includes('/.investor-demo/projects/hometruth-investor-demo-kan45/knowledge.json')));
  for(const patch of [{port:3360},{username:'root'},{host:'remote'}]) {
    const denied=fixture(patch);denied.middleware[0]({},denied.response,()=>assert.fail('unexpected access'));assert.equal(denied.response.status,404);
  }
  const unrelated=fixture({},false,{...alternate,COMPOSE_PROJECT_NAME:'unrelated-production-stack'});
  unrelated.middleware[0]({},unrelated.response,()=>assert.fail('unexpected unrelated-project access'));
  assert.equal(unrelated.response.status,404);
  assert.equal(unrelated.reads.length,0);
  const absent=fixture({},true);await absent.routes.get('/knowledge')({query:{}},absent.response,error=>{throw error;});
  assert.equal(absent.response.status,503);assert.equal(absent.reads.length,1);
});
