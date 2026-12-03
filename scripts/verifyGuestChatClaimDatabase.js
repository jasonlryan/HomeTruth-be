// Writes only a disposable kan30_verify_* schema on loopback Docker MySQL.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {Sequelize, DataTypes} = require('sequelize');
const claim = require('../services/guestChatClaim');
const migration = require('../migrations/20261203180000-create-guest-chat-claims');
const {reply, offerForStoredReply} = require('../services/askManualHandoff');

async function main() {
  if (process.env.KAN30_LOCAL_DB_VERIFY !== 'true') throw Error('Set KAN30_LOCAL_DB_VERIFY=true for disposable local verification');
  const config = JSON.parse(execFileSync('docker', ['inspect', 'hometruth-mysql'], {encoding:'utf8'}))[0];
  const values = Object.fromEntries(config.Config.Env.map(s => {const n=s.indexOf('='); return [s.slice(0,n),s.slice(n+1)];}));
  const port = config.NetworkSettings.Ports['3306/tcp'][0];
  assert.ok(['127.0.0.1','0.0.0.0'].includes(port.HostIp));
  const options = {host:'127.0.0.1',port:Number(port.HostPort),dialect:'mysql',logging:false};
  const root = new Sequelize('mysql','root',values.MYSQL_ROOT_PASSWORD,options);
  const schema = `kan30_verify_${Date.now()}`;
  let db;
  try {
    await root.query(`CREATE DATABASE \`${schema}\``);
    db = new Sequelize(schema,'root',values.MYSQL_ROOT_PASSWORD,options);
    require.cache[require.resolve('../config/database')] = {exports:db};
    const ChatHistory = require('../models/chatHistory');
    const GuestChatSession = require('../models/guestChatSession');
    const Claim = require('../models/guestChatClaim');
    const q = db.getQueryInterface();
    await q.createTable('users',{id:{type:DataTypes.INTEGER,primaryKey:true}});
    await q.bulkInsert('users',[{id:1},{id:2}]);
    await ChatHistory.sync(); await GuestChatSession.sync();
    await q.removeColumn('guest_chat_sessions','action');
    await q.bulkInsert('guest_chat_sessions',[{session_id:'pre-migration',user_message:'Find my washer manual',assistant_reply:reply,createdAt:new Date(),updatedAt:new Date()}]);
    await migration.up(q,Sequelize);
    assert.equal((await GuestChatSession.findOne({where:{session_id:'pre-migration'}})).action,null);
    const dependencies = {db,ChatHistory,GuestChatSession,Claim};
    const run = (sessionId,userId=1,deps=dependencies) => claim(deps,{sessionId,userId});
    const guest = async (sessionId,question='Find my washer manual',answer=reply) => GuestChatSession.create({session_id:sessionId,user_message:question,assistant_reply:answer});
    const rejectStatus = (fn,status) => assert.rejects(fn,e=>e.statusCode===status);
    await rejectStatus(()=>run('',1),400);
    await rejectStatus(()=>run('unknown'),404);
    assert.equal(await Claim.count(),0);
    const ordinary = await ChatHistory.create({user_id:1,conversation_id:'ordinary',userMessage:'Already saved',assistantReply:'Answer',is_saved:true});
    await rejectStatus(()=>run('ordinary'),404);
    await guest('ordinary');
    await rejectStatus(()=>run('ordinary'),409);
    assert.equal(await Claim.count(),0);
    assert.equal((await ordinary.reload()).is_saved,true);
    assert.equal(await GuestChatSession.count({where:{session_id:'ordinary'}}),1);
    await guest('normal','What are survey fees?','Stored advice');
    const normal = await run('normal');
    assert.equal((await ChatHistory.findOne({where:{conversation_id:normal.conversation_id}})).action,null);
    await guest('stable-action','Find my washer manual','New handoff copy');
    await GuestChatSession.update({action:{actionId:'find_appliance_manual',homeId:999,itemId:777}}, {where:{session_id:'stable-action'}});
    const stableAction = await run('stable-action');
    assert.deepEqual((await ChatHistory.findOne({where:{conversation_id:stableAction.conversation_id}})).action,{actionId:'find_appliance_manual'});
    await guest('manual');
    const results = await Promise.all(Array.from({length:5},()=>run('manual')));
    assert.equal(new Set(results.map(r=>r.conversation_id)).size,1);
    assert.equal(results[0].messageCount,1);
    assert.equal(await GuestChatSession.count({where:{session_id:'manual'}}),0);
    const turn = await ChatHistory.findOne({where:{conversation_id:results[0].conversation_id}});
    assert.deepEqual(turn.action,{actionId:'find_appliance_manual'});
    assert.deepEqual(offerForStoredReply(turn),{actions:[{actionId:'find_appliance_manual'}]});
    assert.deepEqual(await run('manual'),results[0]);
    await rejectStatus(()=>run('manual',2),409);
    await guest('race');
    const ownership = await Promise.allSettled([run('race',1),run('race',2)]);
    assert.equal(ownership.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(ownership.find(r=>r.status==='rejected').reason.statusCode,409);
    await guest('rollback'); await guest('rollback','Second question','Second answer');
    let writes=0;
    const failingHistory = {findOne:ChatHistory.findOne.bind(ChatHistory),create: async (...args)=> {
      if (++writes===2) throw Error('Injected second-copy failure');
      return ChatHistory.create(...args);
    }};
    await assert.rejects(()=>run('rollback',1,{...dependencies,ChatHistory:failingHistory}),/Injected/);
    assert.equal(await Claim.count({where:{session_id:'rollback'}}),0);
    assert.equal(await GuestChatSession.count({where:{session_id:'rollback'}}),2);
    assert.equal(await ChatHistory.count({where:{userMessage:'Second question'}}),0);
    assert.equal((await run('rollback')).messageCount,2);
    await ChatHistory.destroy({where:{conversation_id:normal.conversation_id}});
    await rejectStatus(()=>run('normal'),404);
    assert.equal(await GuestChatSession.count({where:{session_id:'normal'}}),0);
    // Guest completion and claim share one row lock. In either commit order,
    // a successful append is copied or a stale completion is rejected.
    const withSession = require('../services/guestChatSessionLock');
    const append = (sessionId) => withSession({db,Claim},sessionId,async(receipt,transaction)=> {
      if (receipt.user_id !== null) throw Object.assign(Error('stale'),{statusCode:409});
      await GuestChatSession.create({session_id:sessionId,user_message:'In-flight turn',assistant_reply:'Advice'}, {transaction});
    });
    await guest('claim-first');
    const claimedFirst = await run('claim-first');
    await rejectStatus(()=>append('claim-first'),409);
    assert.equal(await GuestChatSession.count({where:{session_id:'claim-first'}}),0);
    assert.equal((await run('claim-first')).messageCount,claimedFirst.messageCount);
    await guest('append-first');
    await append('append-first');
    assert.equal((await run('append-first')).messageCount,2);
    await guest('append-race');
    const appendRace = await Promise.allSettled([run('append-race'),append('append-race')]);
    const appendOutcome = appendRace[1];
    const raceClaim = await run('append-race');
    assert.equal(raceClaim.messageCount,appendOutcome.status==='fulfilled'?2:1);
    if (appendOutcome.status==='rejected') assert.equal(appendOutcome.reason.statusCode,409);
    assert.equal(await GuestChatSession.count({where:{session_id:'append-race'}}),0);
    // Legacy null actions still rehydrate without inventing a home or item.
    assert.deepEqual(offerForStoredReply({action:null,userMessage:'Find my washer manual',assistantReply:reply}),{actions:[{actionId:'find_appliance_manual'}]});
    const migratedLegacy = await run('pre-migration');
    assert.deepEqual((await ChatHistory.findOne({where:{conversation_id:migratedLegacy.conversation_id}})).action,{actionId:'find_appliance_manual'});
    await migration.down(q); await migration.up(q,Sequelize);
    assert.equal(await Claim.count(),0);
    assert.equal((await ordinary.reload()).is_saved,true);
    console.log('PASS: real MySQL migration roundtrip, same/different-owner concurrency, retry, rollback, legacy/collision, navigation action and saved conversation isolation');
  } finally {
    if (db) await db.close();
    await root.query(`DROP DATABASE \`${schema}\``);
    await root.close();
  }
}
main().catch(error=>{console.error(error.name,error.message);process.exitCode=1;});
