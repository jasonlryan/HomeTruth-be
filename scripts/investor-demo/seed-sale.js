"use strict";
// Explicit opt-in fixture. Never loaded by the API or its production startup.
const {assertDemoTarget} = require('./target');
async function seedSale(db) {
  const [[maya]] = await db.query("SELECT id FROM users WHERE id=1001 AND email='maya.demo@example.invalid'");
  if (!maya) throw new Error('Seed Maya demo first');
  const [[existing]] = await db.query("SELECT id,property_type,created_by_user_id FROM properties WHERE source_ref='maya-demo:sale-flat:v1'");
  if (existing) {
    const [[owner]] = await db.query("SELECT id FROM property_people WHERE property_id=? AND user_id=1001 AND relationship_type='owner' AND relationship_status='active'",[existing.id]);
    const [[facts]] = await db.query("SELECT COUNT(*) n FROM property_facts WHERE property_id=? AND fact_namespace='title_review' AND is_current=1",[existing.id]);
    if (existing.property_type !== 'flat' || existing.created_by_user_id !== 1001 || !owner || facts.n !== 4)
      throw new Error('Existing sale fixture conflicts or is incomplete; no records changed');
    return existing.id;
  }
  const [home] = await db.query("INSERT INTO properties (property_type,lifecycle_status,source_type,source_ref,created_by_user_id) VALUES ('flat','active','import','maya-demo:sale-flat:v1',1001)");
  const id = home.insertId;
  await db.query("INSERT INTO property_addresses (property_id,address_line_1,town_city,country,source_type,address_fingerprint) VALUES (?,'Synthetic sale flat, 20 Alder Walk','Exampleton','GB','import',?)",[id,'maya-demo-sale-flat-v1']);
  await db.query("INSERT INTO property_people (property_id,user_id,relationship_type,relationship_status,permission_level,is_primary,source_type,source_ref) VALUES (?,1001,'owner','active','manage',1,'system','maya-demo:sale-flat:v1')",[id]);
  for (const [component,titleNumber] of [['flat','TEST-FLAT-01'],['garage','TEST-GARAGE-02']]) {
    const label = `Synthetic ${component} title extract`;
    const [source] = await db.query("INSERT INTO evidence_sources (property_id,source_type,source_name,source_date,extraction_method,excerpt,source_access,extracted_by_user_id) VALUES (?,'system_document',?,'2026-12-09','manual',?,'property_reference',1001)",[id,label,`Synthetic title ${titleNumber} identifies the illustrative ${component}.`]);
    await db.query("INSERT INTO property_facts (property_id,evidence_source_id,source_access,fact_namespace,fact_type,value_json,verification_status,created_from,created_by_user_id) VALUES (?,?,'source_required','title_review','component_coverage',?,'evidence_verified','manual',1001)",[id,source.insertId,JSON.stringify({component,titleNumber,synthetic:true})]);
    await db.query("INSERT INTO property_facts (property_id,source_access,fact_namespace,fact_type,value_json,verification_status,created_from,created_by_user_id) VALUES (?,'property_shared','title_review','transfer_intent',?,'user_confirmed','manual',1001)",[id,JSON.stringify({component,titleNumber,intent:'included',synthetic:true})]);
  }
  return id;
}
async function main() {
  const e=process.env;
  assertDemoTarget(e);
  if (e.DEMO_SALE_SEED !== 'synthetic-only') throw new Error('Set DEMO_SALE_SEED=synthetic-only explicitly');
  const db=await require('mysql2/promise').createConnection({host:e.DB_HOST,port:Number(e.DB_PORT),user:e.DB_USER,password:e.DB_PASSWORD,database:e.DB_NAME});
  try {
    const [[lock]]=await db.query("SELECT GET_LOCK('kan27-sale-seed',10) AS acquired");
    if(lock.acquired !== 1) throw new Error('Another sale seed is running');
    await db.beginTransaction();
    const id=await seedSale(db);
    await db.commit();
    console.log(`Synthetic sale flat ready: property ${id}; original Maya home preserved.`);
  } catch(error) {await db.rollback(); throw error;} finally {await db.end();}
}
if(require.main===module)main().catch(error=>{console.error(error.code||error.message);process.exitCode=1;});
module.exports={seedSale};
