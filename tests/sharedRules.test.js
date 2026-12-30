const test = require('node:test');
const assert = require('node:assert/strict');
const { questionOrder, byField } = require('../services/budgetFields');

function stub(name, exports) {
  require.cache[require.resolve(name)] = { loaded: true, exports };
}
function response() {
  return {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
    redirect(url) { this.url = url; },
  };
}

test('budget turns preserve transcript metadata, current/next question and readiness', async t => {
  let row;
  stub('../models/budgetCalculations', { findOne: () => row });
  stub('../services/savedItemQuota', {});
  stub('../config/env', { ai: {} });
  stub('openai', class {
    chat = { completions: { create: () => ({ choices: [{ message: { content: 'Next' } }] }) } };
  });
  const controller = require('../Controllers/budgetCalculation/budget_calculation');
  async function turn(userMessage, fields = {}) {
    row = { ...fields, conversation_history: '{"history":[],"id":42}',
      update(values) { Object.assign(this, values); }, toJSON() { return { ...this }; } };
    const res = response();
    await controller.continueAIBudgetChat({ user: { id: 1 }, body: { userMessage, budgetCalculationId: 2 } },res);
    assert.equal(res.code, 200);
    const { data } = res.body;
    assert.equal(data.budgetCalculation.conversation_history, undefined);
    assert.deepEqual(JSON.parse(row.conversation_history), { id:42, history:[
      { role:'user',content:userMessage },{ role:'assistant',content:data.reply }
    ] });
    return data;
  }
  const invalid = await turn('123');
  assert.ok(invalid.validationErrors.location);
  assert.equal(invalid.questionProgress.currentQuestion, questionOrder[0].question);
  const valid = await turn('Brighton');
  assert.equal(valid.completedQuestions[0].answer,'Brighton');
  assert.equal(valid.questionProgress.currentQuestion,questionOrder[1].question);
  assert.equal(valid.questionProgress.readyForEstimate,false);
  const complete = await turn('Done',Object.fromEntries(questionOrder.map(q => [q.field,1])));
  assert.equal(complete.questionProgress.showEstimateButton,true);
  assert.equal(complete.status,'READY_FOR_ESTIMATE');
  const original = byField.get('location');
  byField.set('location', { ...original, parse: () => ({}) });
  t.after(() => byField.set('location', original));
  const missing = await turn('unsure');
  assert.deepEqual(missing.validationErrors,{});
  assert.match(missing.reply,/still need/);
});

stub('../models/User', {});
for (const [model, controller, key] of [
  ['privacySettings','privacyController','documentRetentionPeriod'],
  ['notification','notification','propertyAlerts']
]) {
  test(model + ' scopes changes, validates defaults and handles unchanged rows', async () => {
    let row;
    stub('../models/'+model, {
      findOne({ where }) { assert.deepEqual(where,{user_id:3}); return row; },
      create(data) { assert.ok(!row); row = data; return row; },
      update(data,{where}) { assert.equal(where.user_id,3); if(row) Object.assign(row,data); return [0]; }
    });
    const settings = require('../Controllers/setting/'+controller);
    async function request(method,body) {
      const res = response();
      await settings[method]({user:{id:3},body},res);
      return res;
    }
    const privacy = model === 'privacySettings';
    const original = privacy ? 90 : true;
    const change = privacy ? 0 : false;
    assert.equal((await request('getSettings')).body.data[key],original);
    assert.equal((await request('updateSettings',{[key]:privacy ? 3651 : 'yes'})).code,400);
    assert.equal((await request('updateSettings',{[key]:change,user_id:9})).code,200);
    assert.equal(row.user_id,3);
    assert.equal(row[key],change);
    assert.equal((await request('resetSettings')).body.data[key],original);
    row = null;
    assert.equal((await request('updateSettings',{[key]:change})).code,201);
    assert.equal(row[key],change);
  });
}

test('login, admin, profile and extension keep distinct session fields', async () => {
  const user = { id:3,email:'test@example.invalid',role:'user',password:'hidden',resetToken:'secret',
    updated_at:'now', update(data) { Object.assign(this,data); } };
  stub('../models/index',{ User: { findOne:()=>user, findByPk:()=>user } });
  stub('../services/emailService',{});
  stub('bcryptjs',{compare:()=>true});
  stub('jsonwebtoken',{sign:({role},secret,{expiresIn})=>role+expiresIn});
  const auth = require('../Controllers/userControler/auth');
  const req = { user,body:{first_name:'Example',remember_me:true},query:{redirect_uri:'https://example.invalid'},session:{user} };
  const res = response();
  await auth.adminLogin(req,res);
  assert.equal(res.code,403);
  user.role = 'admin';
  for (const method of ['adminLogin','login','updateUser']) {
    await auth[method](req,res);
    assert.equal(res.code,200);
    assert.doesNotMatch(JSON.stringify(res.body),/hidden|secret/);
    assert.equal(res.body.data.user.updated_at,method === 'updateUser' ? undefined : 'now');
  }
  await auth.extensionLogin(req,res);
  assert.equal(res.url,'https://example.invalid#access_token=admin7d');
});
