// Disposable local MySQL verification. Never connects through application env.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Sequelize, DataTypes } = require('sequelize');
async function main() {
  if (process.env.KAN6_LOCAL_DB_VERIFY !== 'true') throw new Error('Set KAN6_LOCAL_DB_VERIFY=true for isolated local database verification.');
  const config = JSON.parse(execFileSync('docker', ['inspect', 'hometruth-mysql'], { encoding: 'utf8' }))[0];
  const values = Object.fromEntries(config.Config.Env.map(s => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; }));
  const schema = `kan6_verify_${Date.now()}`;
  const options = { host: '127.0.0.1', port: Number(config.NetworkSettings.Ports['3306/tcp'][0].HostPort), dialect: 'mysql', logging: false };
  const root = new Sequelize('mysql', 'root', values.MYSQL_ROOT_PASSWORD, options);
  let db;
  try {
    await root.query(`CREATE DATABASE \`${schema}\``);
    db = new Sequelize(schema, 'root', values.MYSQL_ROOT_PASSWORD, options);
    const q = db.getQueryInterface(), pk = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true };
    await q.createTable('users', { id: pk }); await q.createTable('properties', { id: pk });
    await q.createTable('userDocuments', { id: pk });
    await q.bulkInsert('users', [{ id: 1 }, { id: 2 }]); await q.bulkInsert('properties', [{ id: 42 }, { id: 43 }]);
    await require('../migrations/20261029120000-create-home-items').up(q, Sequelize);
    await require('../migrations/20261029130000-create-home-item-answers').up(q, Sequelize);
    await require('../migrations/20260530143000-create-property-tasks').up(q, Sequelize);
    require.cache[require.resolve('../config/database')] = { exports: db };
    const Item = require('../models/homeItem'), Evidence = require('../models/homeItemEvidence');
    const Task = require('../models/propertyTask'), TaskEvent = require('../models/propertyTaskStatusEvent');
    const Person = db.define('VerifyPerson', { user_id: DataTypes.INTEGER, property_id: DataTypes.INTEGER, relationship_status: DataTypes.STRING, permission_level: DataTypes.STRING }, { timestamps: false });
    await Person.sync(); await Person.bulkCreate([{ user_id: 1, property_id: 42, relationship_status: 'active', permission_level: 'admin' }, { user_id: 2, property_id: 42, relationship_status: 'active', permission_level: 'read' }]);
    const Document = { findAll: async () => [] }, PropertyDocument = { findAll: async () => [] };
    const items = require('../services/homeItemService')({ Item, Evidence, Person, Document, PropertyDocument, Task, TaskEvent, db });
    const visits = require('../services/itemVisits')({ items, Item, Evidence, Task, TaskEvent, db });
    const make = name => items.create(1, 42, { requestKey: randomUUID(), record: { name, category: 'system', identity: { method: 'manual' }, history: [{ date: '2020-01-01', type: 'installation', description: 'Synthetic installation', provider: 'Prior provider' }] } });
    const boiler = await make('Synthetic kitchen boiler'), other = await make('Synthetic second boiler');
    const event = overrides => ({ eventId: randomUUID(), visitId: randomUUID(), status: 'completed', type: 'service', description: 'Synthetic service', date: '2021-01-01', outcome: 'Owner confirms work completed', provider: 'Example service provider', sourceKind: 'owner_declaration', source: 'Synthetic owner declaration', nextDate: '2022-01-01', nextDateSource: 'Explicit owner-supplied due date', ...overrides });
    const first = event();
    await visits.append(1, 42, boiler.id, { version: 1, event: first });
    await visits.append(1, 42, boiler.id, { version: 1, event: first }); // semantic JSON retry after MySQL key reordering
    await visits.append(1, 42, boiler.id, { version: 2, event: event({ date: '2022-01-01', nextDate: '2023-01-01' }) });
    await visits.append(1, 42, other.id, { version: 1, event: event() });
    assert.equal(await Task.count(), 2); assert.equal((await items.get(1, 42, boiler.id)).record.history.length, 3);
    const proposal = event({ status: 'proposed', date: '', outcome: '', nextDate: '', sourceKind: 'quote' });
    await visits.append(1, 42, boiler.id, { version: 3, event: proposal });
    await visits.append(1, 42, boiler.id, { version: 4, event: { ...proposal, eventId: randomUUID(), previousEventId: proposal.eventId, status: 'cancelled' } });
    await assert.rejects(visits.append(1, 42, boiler.id, { version: 5, event: event({ sourceKind: 'quote' }) }), /quote/);
    await assert.rejects(visits.append(2, 42, boiler.id, { version: 5, event: event() }), { statusCode: 403 });
    await assert.rejects(visits.append(1, 43, boiler.id, { version: 5, event: event() }), { statusCode: 404 });
    const concurrent = await Promise.allSettled([visits.append(1, 42, boiler.id, { version: 5, event: event({ date: '2023-01-01', nextDate: '' }) }), visits.append(1, 42, boiler.id, { version: 5, event: event({ date: '2023-01-01', nextDate: '' }) })]);
    assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal((await Task.findOne({ where: { source_id: boiler.id } })).status, 'completed');
    assert.equal((await Task.findOne({ where: { source_id: other.id } })).status, 'open');
    // Persisted audit is readable through a fresh service instance.
    const reread = await require('../services/homeItemService')({ Item, Evidence, Person, Document, PropertyDocument, db }).get(1, 42, boiler.id);
    assert.equal(reread.record.history.length, 6); assert.equal(reread.record.history[0].provider, 'Prior provider');
    await assert.rejects(items.update(1, 42, boiler.id, { version: 6, record: { ...reread.record, history: [] } }), /preserved/);
    // Archive is atomic with retiring only this physical item's open reminder.
    const retiring = await items.create(1, 42, { requestKey: randomUUID(), record: { name: 'Retired boiler', category: 'system', identity: { method: 'manual' }, history: [] } });
    await visits.append(1, 42, retiring.id, { version: 1, event: event() });
    const future = new Date(); future.setUTCDate(future.getUTCDate() + 1);
    await assert.rejects(visits.append(1, 42, retiring.id, { version: 2, event: event({ date: future.toISOString().slice(0, 10), nextDate: '' }) }), /future actual date/);
    assert.equal((await Item.findByPk(retiring.id)).version, 2);
    const unrelated = await Task.create({ property_id: 42, task_type: 'known_issue_follow_up', title: 'Unrelated property task', source_model: 'PropertyFact', source_id: retiring.id, status: 'open' });
    const retiringReminder = await Task.findOne({ where: { source_id: retiring.id, source_model: 'HomeItem' } });
    const otherStatus = (await Task.findOne({ where: { source_id: other.id, source_model: 'HomeItem' } })).status;
    const auditCreate = TaskEvent.create;
    TaskEvent.create = async () => { throw new Error('Injected audit failure'); };
    try { await assert.rejects(items.update(1, 42, retiring.id, { version: 2, archived: true }), /Injected audit failure/); }
    finally { TaskEvent.create = auditCreate; }
    assert.equal((await Item.findByPk(retiring.id)).archived, false);
    assert.equal((await Task.findByPk(retiringReminder.id)).status, 'open');
    await items.update(1, 42, retiring.id, { version: 2, archived: true });
    assert.equal((await Item.findByPk(retiring.id)).archived, true);
    assert.equal((await Task.findByPk(retiringReminder.id)).status, 'not_relevant');
    assert.equal((await Task.findByPk(unrelated.id)).status, 'open');
    assert.equal((await Task.findOne({ where: { source_id: other.id, source_model: 'HomeItem' } })).status, otherStatus);
    assert.equal((await TaskEvent.findOne({ where: { property_task_id: retiringReminder.id, to_status: 'not_relevant' } })).reason, 'physical item archived');
    console.log('KAN-6 archive MySQL PASS: audit failure rolls back, exact-item reminder retired, other item preserved.');
    console.log('KAN-6 isolated MySQL PASS: two visits/two boilers, persistence, retries/concurrency, quote noncompletion, cancellation, unknown next due, role/home gates, immutable history.');
    // Actual router + authentication on isolated data for optional UI rehearsal.
    const express = require('express'), jwt = require('jsonwebtoken');
    const app = express(); app.use(require('cors')({ origin: 'http://127.0.0.1:3036', credentials: true })); app.use(express.json());
    const secret = randomUUID();
    require.cache[require.resolve('../config/env')] = { exports: { jwtSecret: secret } };
    require.cache[require.resolve('../models')] = { exports: { PropertyPerson: Person, UserDocument: Document, PropertyDocument, PropertyTask: Task, PropertyTaskStatusEvent: TaskEvent } };
    require.cache[require.resolve('../services/itemProvider')] = { exports: { applianceRuntime: null } };
    require.cache[require.resolve('../services/homeAgents')] = { exports: () => ({ applianceAgent: { latest: async () => null }, agents: {} }) };
    require.cache[require.resolve('../services/importApplianceManual')] = { exports: () => ({}) };
    require.cache[require.resolve('../services/userDocumentVectorService')] = { exports: {} };
    app.get('/review-session', (req, res) => res.json({ token: jwt.sign({ id: 1 }, secret, { expiresIn: '1h' }), boilerId: boiler.id, secondBoilerId: other.id, homeId: 42 }));
    app.use('/api', require('../Middleware/authMiddleware'));
    app.get('/api/property-records', (req, res) => res.json({ data: [{ property: { id: 42 }, currentAddress: { addressLine1: 'Synthetic service-history review home' }, relationship: { permissionLevel: 'admin' } }] }));
    app.use('/api/property-records/:propertyId', require('../routes/homeItemRoutes'));
    app.use((req, res) => res.json({ data: [], success: true }));
    const server = await new Promise(resolve => { const listening = app.listen(8363, '127.0.0.1', () => resolve(listening)); });
    try {
      const endpoint = `http://127.0.0.1:8363/api/property-records/42/items/${other.id}/visits`;
      let result = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: 2, event: event() }) }); assert.equal(result.status, 401);
      result = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: jwt.sign({ id: 2 }, secret) }, body: JSON.stringify({ version: 2, event: event() }) }); assert.equal(result.status, 403);
      result = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: jwt.sign({ id: 1 }, secret) }, body: JSON.stringify({ version: 2, event: event({ date: '2022-01-01', nextDate: '2023-01-01' }) }) }); assert.equal(result.status, 200, await result.text());
      await visits.append(1, 42, other.id, { version: 3, event: event({ type: 'repair', date: '2024-01-01', nextDate: '' }) });
      const annualService = await Task.findOne({ where: { source_id: other.id } });
      assert.equal(annualService.status, 'open'); assert.equal(annualService.due_date, '2023-01-01');
      console.log('Actual authenticated item-visits HTTP route PASS: missing token 401, read-only 403, authorized persisted write 200.');
      if (process.argv.includes('--serve')) {
        console.log('KAN-6 review API ready at 127.0.0.1:8363; synthetic session at /review-session. Ctrl-C cleans isolated schema.');
        await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
      }
    } finally { await new Promise(resolve => server.close(resolve)); }

  } finally {
    if (db) await db.close(); await root.query(`DROP DATABASE IF EXISTS \`${schema}\``); await root.close();
  }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
