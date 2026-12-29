const test = require('node:test');
const assert = require('node:assert/strict');
const { questionOrder, byField, progress } = require('../services/budgetFields');

test('ordered budget parsers and progress preserve zero and skip missing answers', () => {
  const inputs = ['Brighton', '50k', '0', 'good', '8000', 'none', '1500', '25', '120', '10', 'zero', 'none'];
  assert.equal(byField.size, inputs.length);
  const record = {};
  for (const { field, index } of questionOrder) {
    assert.equal(progress(record).remainingQuestions[0].field, field);
    record[field] = byField.get(field).parse(inputs[index - 1]).value;
  }
  assert.equal(progress(record).completionPercentage, 100);
  assert.equal(record.household_income, 50000);
  for (const field of ['other_income', 'monthly_debt_payments', 'hoa_fees']) {
    assert.equal(record[field], 0);
    for (const value of ['', null, undefined]) {
      assert.equal(progress({ ...record, [field]: value }).answeredCount, 11);
    }
  }
  assert.ok(byField.get('loan_term_years').parse('unknown').error);
});

// Opt in with the published loopback port of a disposable MySQL fixture.
// Only the fixture account on ht369_test is used. Each run creates fresh users.
test('authenticated note and budget routes share the final slot', { skip: !process.env.HT369_MYSQL_PORT }, async t => {
  const port = Number(process.env.HT369_MYSQL_PORT);
  assert.ok(Number.isInteger(port) && port > 1024 && port !== 3306);
  Object.assign(process.env, {
    NODE_ENV: 'test', PORT: '0', DB_HOST: '127.0.0.1', DB_PORT: String(port),
    DB_NAME: 'ht369_test', DB_USER: 'fixture', DB_PASSWORD: 'fixture',
    JWT_SECRET: 'fixture', SENDGRID_API_KEY: 'fixture', OPENAI_API_KEY: 'fixture',
    FRONTEND_URL: 'fixture', APP_NAME: 'fixture', SERVER_BASE_URL: 'fixture',
    AGENCY_REF: 'fixture', CLIENT_ID: 'fixture', CLIENT_SECRET: 'fixture',
  });
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const { User, ChatHistory, BudgetCalculation, SavedNote } = require('../models');
  t.after(() => User.sequelize.close());
  for (const model of [User, ChatHistory, BudgetCalculation, SavedNote]) await model.sync();
  const app = express();
  app.use(express.json());
  app.use('/notes', require('../routes/savedNote'));
  app.use('/budget', require('../routes/budgetCalculation'));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());

  async function fixture() {
    const { id: user_id } = await User.create({ email: 'fixture@example.test', password: 'fixture' });
    const token = jwt.sign({ id: user_id }, process.env.JWT_SECRET);
    async function request(method, path, body) {
      const res = await fetch('http://127.0.0.1:' + server.address().port + path, {
        method, headers: { authorization: token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, ...await res.json() };
    }
    const chats = await ChatHistory.bulkCreate([1, 2, 3, 4].map(n => ({
      user_id, userMessage: 'Question ' + n, assistantReply: 'Answer',
    })));
    const budgets = await BudgetCalculation.bulkCreate([true, true, false].map(is_saved => ({
      user_id, is_saved, conversation_history: JSON.stringify({ messages: [{ role: 'assistant', message: 'Earlier reply' }] }),
    })));
    const note = i => request('POST', '/notes', { chat_history_id: chats[i].id, title: 'Note ' + i });
    const first = await note(0);
    assert.equal(first.status, 201);
    assert.equal((await note(0)).status, 409);
    assert.equal((await note(1)).status, 201);
    return { request, note, id: budgets[2].id, saved: budgets[0].id, first: first.data.savedNote.id };
  }

  const users = await Promise.all([fixture(), fixture()]);
  assert.equal((await users[0].request('PATCH', '/budget/' + users[1].id + '/save/Other')).status, 404);
  // Force a failure after INSERT to prove the transaction actually rolls back.
  SavedNote.addHook('afterCreate', 'fixtureFailure', () => { throw new Error('fixture failure'); });
  try {
    const failed = await users[0].note(3);
    assert.equal(failed.status, 500);
    assert.equal((await users[0].request('GET', '/notes/all-saved-items')).data.pagination.totalSavedItems, 4);
  } finally {
    SavedNote.removeHook('afterCreate', 'fixtureFailure');
  }
  await Promise.all(users.map(async ({ request, note, id, saved, first }) => {
    const race = await Promise.all([note(2), request('PATCH', '/budget/' + id + '/save/Estimate')]);
    assert.equal(race.filter(r => r.success).length, 1);
    const rejected = race.find(r => !r.success);
    assert.deepEqual([rejected.status, rejected.code, rejected.used, rejected.limit], [400, 'SAVED_ITEM_LIMIT', 5, 5]);
    assert.equal((await request('PATCH', '/budget/' + saved + '/save/Renamed')).data.totalSavedItems, 5);
    const page = await request('GET', '/notes/all-saved-items?limit=1&search=Renamed');
    assert.equal(page.data.pagination.totalItems, 1);
    assert.equal(page.data.pagination.totalSavedItems, 5);
    assert.equal((await note(3)).code, 'SAVED_ITEM_LIMIT');
    assert.equal((await request('DELETE', '/notes/' + first)).data.totalSavedItems, 4);
    assert.equal((await note(3)).data.totalSavedItems, 5);

    const answers = { monthly_debt_payments: 0, other_income: 0, hoa_fees: 0, location: 'Brighton' };
    const update = body => request('PUT', '/budget/update-all/' + saved, body);
    assert.equal((await update(answers)).status, 200);
    assert.equal((await update({ location: 'Changed', unknown: 1 })).status, 400);
    const status = async () => (await request('GET', '/budget/status/' + saved)).data;
    const reopened = await status();
    assert.equal(reopened.completedFields, 4);
    for (const [field, value] of Object.entries(answers)) {
      assert.equal(reopened.fieldsWithAnswers.find(f => f.fieldName === field).answer, value);
    }
    assert.equal((await update({ other_income: '' })).data.completionPercentage, 25);
    const cleared = await status();
    assert.ok(cleared.missingFields.includes('other_income'));
    assert.equal(cleared.chatHistory[0].content, 'Earlier reply');
    assert.equal(cleared.budgetCalculation.conversation_history, reopened.budgetCalculation.conversation_history);
    const retry = await request('POST', '/budget/continue-ai-chat', { budgetCalculationId: saved, userMessage: 'unknown' });
    assert.equal(retry.data.questionProgress.percentage, cleared.completionPercentage);
    const history = JSON.parse((await status()).budgetCalculation.conversation_history);
    assert.equal(history.messages[0].message, 'Earlier reply');
    assert.equal(history.messages.length, 3);
    assert.ok(retry.data.validationErrors[cleared.missingFields[0]]);
  }));
});
