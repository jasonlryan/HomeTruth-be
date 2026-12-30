const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const types = ['single_choice', 'multiple_choice', 'text', 'rating', 'unknown'];
const writes = [];
const path = require.resolve('../models/index');
require.cache[path] = { loaded: true, exports: {
    QuizQuestion: { findByPk(id) {
        if (id === 'sentinel-question') throw new Error('sentinel-answer');
        return types[id - 1] && { type: types[id - 1] };
    } },
    QuizOption: {
        findOne: ({ where }) => where.id === 11 && where.question_id === 1,
        findAll: ({ where }) => [21, 22].filter(id => where.question_id === 2 && where.id[Op.in].includes(id))
    },
    QuizAnswer: {
        destroy: ({ where }) => writes.push({ removed: where }),
        create: row => { writes.push(row); return row; },
        findOne: ({ where }) => where.user_id === 'existing' && { update: row => ({ ...row, updated: true }) }
    }
} };
const controller = require('../Controllers/quiz/quizAnswerController');
async function call(method, body, id = 'sentinel-user') {
    const res = { status(n) { this.code = n; return this; }, json(value) { this.body = value; } };
    await controller[method]({ body, user: { id } }, res);
    return res;
}
const valid = [
    { question_id: 1, option_id: 11 }, { question_id: 2, option_id: [21,22] },
    { question_id: 3, answer: 'sentinel-answer' }, { question_id: 4, answer: 50000 },
    { question_id: 4, answer: 750000 }
];
const invalid = [{}, { question_id: 99 }, { question_id: 5 }, { question_id: 1 },
    { question_id: 1, option_id: 21 }, { question_id: 2, option_id: [11] },
    { question_id: 2 }, { question_id: 3 }, ...[undefined,49999,750001,'50000'].map(answer => ({question_id:4,answer}))];
for (const method of ['createAnswer','updateAnswer','updateAllAnswers']) {
    test(method + ' preserves profile answer storage and failures', async () => {
        const batch = method === 'updateAllAnswers';
        const create = method === 'createAnswer';
        const items = [...invalid, ...valid, { question_id: 2, option_id: 21 }];
        writes.length = 0;
        let results;
        if (batch) {
            const res = await call(method, { answers: items });
            assert.equal(res.code,200);
            results = res.body.results;
            assert.deepEqual(results.map(r => r.question_id), items.map(i => i.question_id));
        } else {
            results = [];
            for (const item of items) {
                const res = await call(method,item);
                assert.equal(res.code, res.body.success ? (create ? 201 : 200) : 400);
                results.push(res.body);
            }
            const existing = await call(method,valid[0],'existing');
            assert.equal(existing.code,200);
            assert.equal(existing.body.data.updated,true);
            assert.equal(results[1].message, create ? 'Question with the provided ID does not exist' : 'Question not found');
        }
        assert.deepEqual(results.map(r => r.success), [...invalid.map(() => false),...valid.map(() => true),create]);
        assert.equal(writes.length, create ? 9 : 7);
        assert.deepEqual(writes[0], {user_id:'sentinel-user',...valid[0], ...create ? {} : {answer:null}});
        assert.deepEqual(writes[1].removed, {user_id:'sentinel-user',question_id:2});
        assert.deepEqual(writes.slice(2,4).map(r=>r.option_id),[21,22]);
        assert.deepEqual(writes.slice(4,7).map(r=>r.answer),[['sentinel-answer'],[50000],[750000]]);
    });
}
test('successful and failed requests keep identifiers, answers and database errors out of logs', async t => {
    for (const level of ['log','error','warn']) t.mock.method(console,level,()=>{});
    for (const method of ['createAnswer','updateAnswer','updateAllAnswers']) {
        for (const item of [valid[2], {question_id:'sentinel-question',option_id:'sentinel-option',answer:'sentinel-answer'}]) {
            const res = await call(method,method === 'updateAllAnswers' ? {answers:[item]} : item);
            assert.equal(res.code === 500, item !== valid[2]);
        }
    }
    for (const level of ['log','error','warn']) {
        for (const { arguments: args } of console[level].mock.calls) {
            assert.doesNotMatch(require('node:util').inspect(args),/sentinel/);
        }
    }
});
