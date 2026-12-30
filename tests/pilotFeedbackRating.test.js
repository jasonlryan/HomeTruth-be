const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
function harness() {
  const events = [], queries = [];
  const cohort = { id: 7, Partner: { id: 4 }, status: 'active' };
  const models = {
    PartnerCohort: { async findAll() { return [cohort]; } },
    CohortMember: { async findOne() { return { id: 12, PartnerCohort: cohort }; }, async count() { return 1; } },
    ConsentRecord: { async findOne() { return { id: 1 }; }, async count() { return 1; } },
    PilotEvent: {
      async create(values) { const row = { id: events.length + 1, ...values }; events.push(row); return row; },
      async count({ distinct }) { return distinct ? 0 : events.length; },
      async findAll({ where, group }) {
        queries.push(where);
        if (group && where.event_name === 'pilot_daily_activity') return [];
        if (group) return events.length ? [{ event_name: 'user_feedback_submitted', count: events.length }] : [];
        return where.event_name === 'user_feedback_submitted' ? events : [];
      },
    },
  };
  const filename = require.resolve('../services/pilotAnalyticsService');
  delete require.cache[filename]; const original = Module._load;
  Module._load = function(name, parent, isMain) { if (parent?.filename === filename && name === '../models') return models; return original.call(this, name, parent, isMain); };
  let service; try { service = require(filename); } finally { Module._load = original; }
  return { events, queries, service, models, async metrics() { return (await service.getCohortReport({ period: 'all' })).reports[0].metrics; } };
}
test('comment-only feedback remains participation, with no fabricated zero rating', async () => {
  const h = harness(); await h.service.recordFeedback(1, { comment: 'Useful explanation' });
  assert.equal(h.events[0].metadata.rating, null);
  const metrics = await h.metrics(); assert.equal(metrics.feedbackSubmitted, 1); assert.equal(metrics.averageFeedbackRating, null); assert.equal(metrics.ratedFeedbackCount, 0);
});
test('mixed feedback averages valid supplied ratings only, with an explicit denominator', async () => {
  const h = harness(); for (const rating of [undefined, 4, 5, null, '', '  ']) await h.service.recordFeedback(1, { rating });
  const metrics = await h.metrics(); assert.equal(metrics.feedbackSubmitted, 6); assert.equal(metrics.averageFeedbackRating, 4.5); assert.equal(metrics.ratedFeedbackCount, 2);
});
test('empty report and malformed legacy ratings have no rating instead of zero', async () => {
  const h = harness(); assert.equal((await h.metrics()).averageFeedbackRating, null);
  for (const rating of [null, '', ' ', false, true, [], {}, 0, 6, 'bad', Infinity]) h.events.push({ metadata: { rating } });
  let metrics = await h.metrics(); assert.equal(metrics.averageFeedbackRating, null); assert.equal(metrics.ratedFeedbackCount, 0); assert.equal(metrics.feedbackSubmitted, 11);
  h.events.push({ metadata: { rating: '4' } }); metrics = await h.metrics(); assert.equal(metrics.averageFeedbackRating, 4); assert.equal(metrics.ratedFeedbackCount, 1);
});
test('new supplied rating must be numeric and finite in 1 to 5; invalid input records no event', async () => {
  const h = harness(); for (const rating of [false, true, [], [4], {}, 0, 6, 'bad', Infinity, NaN]) await assert.rejects(h.service.recordFeedback(1, { rating }), /rating must/);
  assert.equal(h.events.length, 0); await h.service.recordFeedback(1, { rating: '4' }); assert.equal(h.events[0].metadata.rating, 4);
});

test('admin observation periods use an inclusive calculation-time upper bound, including all history', async () => {
 const { Op } = require('sequelize'); const h = harness(); const before = new Date(); await h.metrics(); const after = new Date();
 const all = h.queries[0].occurred_at; assert.equal(all[Op.gte], undefined); assert.ok(all[Op.lte] >= before && all[Op.lte] <= after);
 h.queries.length = 0; await h.service.getCohortReport({ period: '7d' }); const rolling = h.queries[0].occurred_at; assert.ok(rolling[Op.gte] < rolling[Op.lte]); assert.ok(rolling[Op.lte] <= new Date());
});

test('best-effort events forward the original context and isolate failure', async t => {
  const { service } = harness();
  const payload = { userId: 7 }, options = { transaction: {} };
  const record = t.mock.method(service, 'recordEvent', async () => 42);
  assert.equal(await service.recordEventSilently(payload, options), 42);
  assert.equal(record.mock.calls[0].arguments[0], payload);
  assert.equal(record.mock.calls[0].arguments[1], options);
  record.mock.mockImplementation(async () => { throw new Error('offline'); });
  t.mock.method(console, 'error', () => {});
  assert.equal(await service.recordEventSilently(payload, options), null);
});
test('cohort selection tries the home first, falling back only on a miss in the same transaction', async () => {
  for (const match of [true, false]) {
    const { models, service } = harness();
    const calls = [], transaction = {};
    const lookup = models.CohortMember.findOne;
    models.CohortMember.findOne = options => {
      calls.push(options);
      return match || !options.where.property_id ? lookup() : null;
    };
    await service.recordEvent({ eventName:'user_feedback_submitted', userId:1, propertyId:2 },{transaction});
    const scoped = {user_id:1,property_id:2};
    assert.deepEqual(calls.map(c => c.where),match ? [scoped] : [scoped,{user_id:1}]);
    for (const call of calls) {
      assert.equal(call.transaction,transaction);
      assert.deepEqual(call.order,[['updatedAt','DESC']]);
      assert.equal(call.include[0].required,true);
    }
  }
});
