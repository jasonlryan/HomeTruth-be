// Real PilotEvent model and MySQL aggregation in a disposable local-only schema.
// Membership/consent context is synthetic; this is not a target-environment acceptance test.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { Sequelize, DataTypes } = require('sequelize');
async function main() {
  if (process.env.KAN19_LOCAL_DB_VERIFY !== 'true') throw new Error('Set KAN19_LOCAL_DB_VERIFY=true to use disposable local MySQL.');
  const config = JSON.parse(execFileSync('docker', ['inspect', 'hometruth-mysql'], { encoding: 'utf8' }))[0];
  const values = Object.fromEntries(config.Config.Env.map(value => { const i = value.indexOf('='); return [value.slice(0, i), value.slice(i + 1)]; }));
  const schema = `kan19_verify_${Date.now()}`;
  const options = { host: '127.0.0.1', port: Number(config.NetworkSettings.Ports['3306/tcp'][0].HostPort), dialect: 'mysql', logging: false };
  const root = new Sequelize('mysql', 'root', values.MYSQL_ROOT_PASSWORD, options);
  let db;
  try {
    await root.query(`CREATE DATABASE \`${schema}\``); db = new Sequelize(schema, 'root', values.MYSQL_ROOT_PASSWORD, options);
    const q = db.getQueryInterface();
    for (const table of ['users', 'properties', 'partners', 'partner_programmes', 'partner_campaigns', 'partner_cohorts', 'cohort_members']) {
      await q.createTable(table, { id: { type: DataTypes.INTEGER, primaryKey: true } }); await q.bulkInsert(table, [{ id: 1 }]);
    }
    require.cache[require.resolve('../config/database')] = { exports: db };
    const PilotEvent = require('../models/pilotEvent'); await PilotEvent.sync();
    const cohort = { id: 1, Partner: { id: 1 }, status: 'active' };
    require.cache[require.resolve('../models')] = { exports: {
      PilotEvent, Partner: {}, PartnerCampaign: {}, PartnerProgramme: {},
      PartnerCohort: { async findAll() { return [cohort]; } },
      CohortMember: { async findOne() { return { id: 1, PartnerCohort: cohort }; }, async count() { return 1; } },
      ConsentRecord: { async findOne() { return { id: 1 }; }, async count() { return 1; } },
    } };
    const service = require('../services/pilotAnalyticsService');
    const report = async () => (await service.getCohortReport({ period: 'all' })).reports[0].metrics;
    assert.equal((await report()).averageFeedbackRating, null);
    await service.recordFeedback(1, { comment: 'Synthetic comment without rating' });
    let metrics = await report(); assert.equal(metrics.averageFeedbackRating, null); assert.equal(metrics.ratedFeedbackCount, 0); assert.equal(metrics.feedbackSubmitted, 1);
    const persisted = await PilotEvent.findOne(); assert.equal(persisted.metadata.rating, null); assert.equal(persisted.metadata.comment, undefined);
    for (const rating of [4, '5', null, '', ' ']) await service.recordFeedback(1, { rating });
    metrics = await report(); assert.equal(metrics.averageFeedbackRating, 4.5); assert.equal(metrics.ratedFeedbackCount, 2); assert.equal(metrics.feedbackSubmitted, 6);
    for (const rating of [true, [4], 0, 6, Infinity]) await assert.rejects(service.recordFeedback(1, { rating }), /rating must/);
    assert.equal(await PilotEvent.count(), 6);
    const sample = (await PilotEvent.findOne()).toJSON(); delete sample.id;
    await PilotEvent.create({ ...sample, metadata: { rating: true } }); await PilotEvent.create({ ...sample, metadata: { rating: 99 } });
    metrics = await report(); assert.equal(metrics.averageFeedbackRating, 4.5); assert.equal(metrics.ratedFeedbackCount, 2); assert.equal(metrics.feedbackSubmitted, 8);
    await PilotEvent.create({ ...sample, occurred_at: new Date(Date.now() + 86400000), metadata: { rating: 1 } });
    for (const period of ['all', '7d', '30d', '90d']) {
      const bounded = (await service.getCohortReport({ period })).reports[0].metrics;
      assert.equal(bounded.feedbackSubmitted, 8); assert.equal(bounded.totalEvents, 8); assert.equal(bounded.averageFeedbackRating, 4.5);
    }
    console.log('KAN-19 isolated MySQL PASS: actual PilotEvent persistence/report queries, comment-only/mixed/none/malformed ratings, rated denominator and unchanged participation counts, and future-event exclusion in all/rolling windows. Synthetic membership context; no reporting enablement or external approval.');
  } finally { if (db) await db.close(); await root.query(`DROP DATABASE IF EXISTS \`${schema}\``); await root.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
