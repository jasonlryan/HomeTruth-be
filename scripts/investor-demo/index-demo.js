"use strict";

// Deliberately independent of application models/config: never imports schema
// sync, ambient production credentials, or the ordinary production collections.
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { DEFAULT_PROJECT, projectDirectory } = require("./project-state");

const MODEL = "text-embedding-3-small";
const DIMENSIONS = 1536;
const OWNER = "investor-demo-index-v1";
const SHARED = "investor_demo_documents";
const PRIVATE = "investor_demo_user_documents";
const LOCK_NAME = "hometruth-investor-demo:index-v1";
const FILENAMES = ["survey.pdf", "quote.pdf", "repair-invoice.pdf", "bosch-WAN28281GB.pdf"];
const LIMITS = { documents: 512, points: 4096, characters: 8_000_000, chunkCharacters: 12_000, requests: 128, batch: 32, scannedPoints: 20_000 };
const hash = value => createHash("sha256").update(value).digest("hex");

function port(value, fallback) {
  const text = String(value ?? fallback);
  assert(/^[1-9]\d{0,4}$/.test(text) && Number(text) <= 65535, "Invalid demo port");
  return Number(text);
}

function configuration(root, env, runtime = {}) {
  const project=runtime.COMPOSE_PROJECT_NAME || DEFAULT_PROJECT;
  assert(!env.COMPOSE_PROJECT_NAME || env.COMPOSE_PROJECT_NAME===project,"Saved demo project differs from requested project");
  assert(!runtime.DEMO_DB_PORT || runtime.DEMO_DB_PORT===env.DB_PORT,"Requested DB port differs from saved demo target");
  require("./target").assertDemoTarget({...env,COMPOSE_PROJECT_NAME:project,DEMO_DB_PORT:env.DEMO_DB_PORT || env.DB_PORT});
  assert.equal(env.DB_HOST, "127.0.0.1", "Expected loopback demo DB");
  assert.equal(env.DB_NAME, "hometruth_investor_demo", "Expected dedicated demo DB");
  assert.equal(env.DB_USER, "investor_demo", "Expected dedicated demo DB user");
  assert(typeof env.DB_PASSWORD === "string" && env.DB_PASSWORD.length > 0, "Missing demo DB password");
  const savedQdrantPort=String(env.DEMO_QDRANT_PORT || 6360);
  assert(!runtime.DEMO_QDRANT_PORT || runtime.DEMO_QDRANT_PORT===savedQdrantPort,"Requested Qdrant port differs from saved demo target");
  const qdrantPort=port(savedQdrantPort);
  assert(qdrantPort!==Number(env.DB_PORT),"Demo DB and Qdrant need separate ports");
  if(project==="hometruth-investor-demo") assert.equal(qdrantPort,6360,"Unexpected default Qdrant port");
  else assert(![3360,6360,8360].includes(qdrantPort),"Separate projects cannot use default demo ports");
  return {
    root,
    db: {host:"127.0.0.1", port:port(env.DB_PORT), database:env.DB_NAME, user:env.DB_USER, password:env.DB_PASSWORD},
    qdrantUrl: `http://127.0.0.1:${qdrantPort}`,
    key: runtime.INVESTOR_DEMO_EMBEDDINGS_KEY,
  };
}

function point(payload, key) {
  const digest = hash(key);
  const id = [digest.slice(0,8),digest.slice(8,12),"5"+digest.slice(13,16),"8"+digest.slice(17,20),digest.slice(20,32)].join("-");
  return {id, payload:{...payload, index_owner:OWNER, embedding_model:MODEL, source_hash:hash(JSON.stringify(payload))}};
}

function text(value) {
  assert(typeof value === "string" && value.trim().length > 0 &&
    value.length <= LIMITS.chunkCharacters && Buffer.byteLength(value, "utf8") <= 8000,
  "Missing or oversized source chunk");
  return value;
}

function sharedPoints(documents) {
  assert(Array.isArray(documents) && documents.length > 0 && documents.length <= LIMITS.documents, "Invalid shared snapshot size");
  assert(documents.every(document=>Array.isArray(document?.chunks)) && documents.reduce((sum,document)=>sum+document.chunks.length,0)<=LIMITS.points,"Shared chunk budget exceeded");
  const documentsSeen = new Set();
  return documents.flatMap(document => {
    assert(document && /^[a-f0-9]{64}$/.test(document.id) && !documentsSeen.has(document.id), "Invalid or duplicate shared document ID");
    documentsSeen.add(document.id);
    assert(["general","urls"].includes(document.namespace), "Private/unknown snapshot namespace is forbidden");
    assert(typeof document.name === "string" && document.name.trim() && document.name.length <= 2048, "Invalid shared title");
    assert(Array.isArray(document.chunks) && document.chunks.length > 0, "Empty shared document");
    const chunksSeen = new Set();
    return document.chunks.map((chunk, index) => {
      assert(chunk && typeof chunk.id === "string" && chunk.id.length > 0 && chunk.id.length <= 2048 && !chunksSeen.has(chunk.id), "Invalid or duplicate source chunk ID");
      chunksSeen.add(chunk.id);
      return point({text:text(chunk.text),title:document.name,filename:document.name,document_id:document.id,source:document.namespace,chunk_index:index}, `shared:${document.id}:${chunk.id}`);
    });
  });
}

function split(body, size = 1000, overlap = 100) {
  assert(Number.isSafeInteger(size) && Number.isSafeInteger(overlap) && size > overlap && overlap >= 0, "Invalid chunk bounds");
  assert(typeof body === "string" && body.length <= LIMITS.characters, "Oversized private document");
  const normalized = body.replace(/\s+/g," ").trim();
  assert(normalized.length > 0, "Empty private document");
  const chunks = [];
  for (let start = 0; start < normalized.length;) {
    const end = Math.min(start + size, normalized.length);
    chunks.push(normalized.slice(start,end));
    if (end === normalized.length) break;
    start = end - overlap;
  }
  return chunks;
}

function privatePoints(documents) {
  assert(Array.isArray(documents) && documents.length<=FILENAMES.length,"Unexpected private fixture document count");
  assert(documents.reduce((sum,document)=>sum+(typeof document.text_content==='string'?document.text_content.length:0),0)<=LIMITS.characters,"Private fixture character budget exceeded");
  const names = new Set(), ids = new Set();
  return documents.flatMap(document => {
    assert(Number.isSafeInteger(document.id) && document.id > 0 && !ids.has(document.id), "Invalid private document ID");
    assert.equal(document.user_id,1001,"Unexpected private owner");
    assert(FILENAMES.includes(document.name) && !names.has(document.name), "Unexpected or duplicate fixture filename");
    names.add(document.name); ids.add(document.id);
    const provenance = typeof document.ai_analysis === "string" ? JSON.parse(document.ai_analysis) : document.ai_analysis;
    assert(provenance?.demo_only === true && provenance.dataset_id === "maya-demo", "Private document lacks synthetic fixture provenance");
    if (!document.is_active) return [];
    assert.equal(document.status,"ready","Private fixture is not ready");
    assert.deepEqual(document.propertyIds,[1001],"Private fixture has unexpected property links");
    return split(document.text_content).map((chunk,index) => point({text:chunk,document_id:document.id,user_id:1001,property_id:1001,property_ids:[1001],filename:document.name,category:document.category,doc_type:document.doc_type,chunk_index:index},`maya:${document.id}:${index}`));
  });
}

function owned(collection, payload) {
  if (payload?.index_owner !== OWNER) return false;
  if (collection === SHARED) return ["general","urls"].includes(payload.source) && /^[a-f0-9]{64}$/.test(payload.document_id || "");
  return payload.user_id === 1001 && payload.property_id === 1001 && FILENAMES.includes(payload.filename);
}

function approvedLegacy(previous, expected) {
  if (previous?.id !== expected.id || previous.payload?.index_owner != null) return false;
  const {index_owner, ...legacyPayload}=expected.payload;
  return isDeepStrictEqual(previous.payload,legacyPayload);
}

function vector(value) {
  return Array.isArray(value) && value.length === DIMENSIONS && value.every(Number.isFinite) && value.some(number=>number!==0);
}

async function plan(qdrant, collection, desired) {
  assert([SHARED,PRIVATE].includes(collection),"Only dedicated demo collections are allowed");
  assert(desired.length<=LIMITS.points,"Demo point budget exceeded");
  let exists = true;
  try {
    const info = await qdrant.getCollection(collection);
    const config = info.config?.params?.vectors;
    assert(config && config.size === DIMENSIONS && config.distance === "Cosine", "Unexpected demo collection vector schema");
  } catch (error) {
    if (error.status !== 404) throw error;
    exists = false;
  }
  const known = new Map();
  if (exists) {
    let offset;
    const offsets = new Set();
    do {
      const page = await qdrant.scroll(collection,{limit:256,offset,with_payload:true,with_vector:false});
      for (const row of page.points) {
        assert(!known.has(row.id),"Repeated demo index point");known.set(row.id,row);
        assert(known.size <= LIMITS.scannedPoints,"Demo index exceeds scan bound");
      }
      offset = page.next_page_offset;
      if (offset != null) { assert(!offsets.has(String(offset)),"Repeated demo index page");offsets.add(String(offset)); }
    } while (offset != null);
  }
  const wanted = new Set(desired.map(row => row.id));
  const desiredById = new Map(desired.map(row => [row.id, row]));
  const stale = [...known.values()]
    .filter(row => owned(collection, row.payload) && !wanted.has(row.id))
    .map(row => row.id);
  const vectors = new Map();
  for (let start = 0; start < desired.length; start += LIMITS.batch) {
    const ids = desired.slice(start, start + LIMITS.batch).map(row => row.id).filter(id => known.has(id));
    if (!ids.length) continue;
    const existing = await qdrant.retrieve(collection, {ids, with_vector: true, with_payload: false});
    for (const row of existing) {
      if (vector(row.vector)) vectors.set(row.id, row.vector);
    }
  }
  const changed = desired.filter(row => {
    const previous = known.get(row.id);
    assert(!previous || owned(collection, previous.payload) || approvedLegacy(previous, row),
      "Desired ID collides with a foreign demo point");
    return !previous || !vectors.has(row.id) ||
      previous.payload?.source_hash !== row.payload.source_hash ||
      previous.payload?.embedding_model !== MODEL ||
      !isDeepStrictEqual(previous.payload, row.payload);
  });
  // Payload-only changes need no paid request when an existing vector is valid.
  const reuse = [];
  for (const row of changed) {
    const previous = known.get(row.id)?.payload;
    if (previous?.text === row.payload.text && previous?.embedding_model === MODEL && vectors.has(row.id)) {
      row.vector = vectors.get(row.id);
      reuse.push(row.id);
    }
  }
  const unmanaged = [...known.values()].filter(row => {
    const expected = desiredById.get(row.id);
    return !owned(collection, row.payload) && !(expected && approvedLegacy(row, expected));
  }).length;
  return {
    collection, desired, exists, stale, changed,
    needed: changed.filter(row => !row.vector),
    reused: reuse.length,
    unmanaged,
  };
}

async function reconcile(qdrant, embeddings, plans) {
  const needed = plans.flatMap(item => item.needed);
  const requests = Math.ceil(needed.length / LIMITS.batch);
  assert(requests <= LIMITS.requests, "Embedding request budget exceeded");
  assert(!needed.length || embeddings, "Set INVESTOR_DEMO_EMBEDDINGS_KEY for the bounded indexing run");
  // Finish and validate every paid response before mutating the local index.
  for (let start = 0; start < needed.length; start += LIMITS.batch) {
    const batch = needed.slice(start, start + LIMITS.batch);
    const response = await embeddings.create({model: MODEL, input: batch.map(row => row.payload.text)});
    assert.equal(response.model, MODEL, "Unexpected embedding response model");
    assert(Array.isArray(response.data) && response.data.length === batch.length, "Incomplete embedding response");
    const seen = new Set();
    for (const result of response.data) {
      assert(Number.isInteger(result.index) && result.index >= 0 && result.index < batch.length &&
        !seen.has(result.index) && vector(result.embedding), "Invalid embedding response");
      seen.add(result.index);
      batch[result.index].vector = result.embedding;
    }
  }
  const summaries = [];
  for (const item of plans) {
    if (!item.exists) {
      await qdrant.createCollection(item.collection, {vectors: {size: DIMENSIONS, distance: "Cosine"}});
    }
    for (let start = 0; start < item.changed.length; start += LIMITS.batch) {
      await qdrant.upsert(item.collection, {wait: true, points: item.changed.slice(start, start + LIMITS.batch)});
    }
    for (let start = 0; start < item.stale.length; start += 256) {
      await qdrant.delete(item.collection, {wait: true, points: item.stale.slice(start, start + 256)});
    }
    // Verify actual owned contents; do not label planned writes as verified.
    const after = await plan(qdrant, item.collection, item.desired);
    assert(after.changed.length === 0 && after.stale.length === 0, "Demo index did not converge");
    summaries.push({
      collection: item.collection,
      verifiedChunks: item.desired.length,
      embedded: item.needed.length,
      payloadOnlyUpdated: item.reused,
      unchanged: item.desired.length - item.changed.length,
      deleted: item.stale.length,
      unmanagedPoints: after.unmanaged,
    });
  }
  return {embeddingRequests: requests, collections: summaries};
}

async function loadPrivate(db) {
  const [[identity]] = await db.execute(`SELECT u.id,u.email,p.source_ref
    FROM users u JOIN properties p ON p.id=1001
    JOIN property_people pp ON pp.property_id=p.id AND pp.user_id=u.id
    WHERE u.id=1001 AND pp.relationship_type='owner'
      AND pp.relationship_status='active' AND pp.permission_level='manage'
      AND (pp.start_date IS NULL OR pp.start_date<=UTC_DATE())
      AND (pp.end_date IS NULL OR pp.end_date>UTC_DATE()) FOR UPDATE`);
  assert(identity?.id === 1001 && identity.email === 'maya.demo@example.invalid' &&
    identity.source_ref === 'maya-demo:home', "Unexpected demo fixture identity");
  const [documents] = await db.execute(`SELECT id,user_id,name,status,is_active,text_content,
    category,doc_type,ai_analysis,chunks_count,vector_ids FROM userDocuments
    WHERE user_id=1001 AND name IN (?,?,?,?) ORDER BY id FOR UPDATE`, FILENAMES);
  for (const document of documents) {
    const [links] = await db.execute(`SELECT property_id FROM property_documents
      WHERE user_document_id=? AND is_active=1 ORDER BY property_id FOR UPDATE`, [document.id]);
    document.propertyIds = links.map(row => row.property_id);
  }
  return documents;
}

async function acquireLock(db) {
  const [[result]] = await db.execute("SELECT GET_LOCK(?, 0) AS acquired", [LOCK_NAME]);
  assert.equal(result?.acquired, 1, "Demo indexing is already running against this database");
}

async function main() {
  assert(process.argv.length === 2, "This demo-only command takes no positional arguments");
  const root = path.resolve(__dirname, "../..");
  const directory = projectDirectory(root, process.env.COMPOSE_PROJECT_NAME);
  let db;
  let locked = false;
  try {
    const dotenv = require("dotenv");
    const settings = dotenv.parse(await fs.readFile(path.join(directory, "local.env")));
    const config = configuration(root, settings, process.env);
    const snapshot = await fs.readFile(path.join(directory, "knowledge.json"));
    assert(snapshot.length <= 16_000_000, "Oversized shared snapshot");
    const knowledge = JSON.parse(snapshot);
    const shared = sharedPoints(knowledge);
    db = await require("mysql2/promise").createConnection(config.db);
    await acquireLock(db);
    locked = true;
    await db.beginTransaction();
    const documents = await loadPrivate(db);
    const privateRows = privatePoints(documents);
    const all = [...shared, ...privateRows];
    assert(all.length <= LIMITS.points && new Set(all.map(row => row.id)).size === all.length,
      "Invalid total point count or duplicate IDs");
    assert(all.reduce((sum, row) => sum + row.payload.text.length, 0) <= LIMITS.characters,
      "Source character budget exceeded");
    const qdrant = new (require("@qdrant/js-client-rest").QdrantClient)({url: config.qdrantUrl, timeout: 30_000});
    const plans = [await plan(qdrant, SHARED, shared), await plan(qdrant, PRIVATE, privateRows)];
    const needed = plans.reduce((sum, item) => sum + item.needed.length, 0);
    const embeddings = config.key ? new (require("openai"))({
      apiKey: config.key,
      baseURL: "https://api.openai.com/v1",
      maxRetries: 0,
      timeout: 60_000,
    }).embeddings : null;
    console.log(JSON.stringify({
      demoOnly: true,
      dbHost: config.db.host,
      dbPort: config.db.port,
      qdrantUrl: config.qdrantUrl,
      desiredChunks: all.length,
      embeddingRequests: Math.ceil(needed / LIMITS.batch),
      maximumRequests: LIMITS.requests,
    }));
    const result = await reconcile(qdrant, embeddings, plans);
    for (const document of documents) {
      const chunks = privateRows.filter(row => row.payload.document_id === document.id);
      const ids = chunks.map(row => row.id);
      let previousIds = document.vector_ids;
      if (typeof previousIds === "string") {
        try { previousIds = JSON.parse(previousIds); }
        catch { previousIds = null; }
      }
      if (document.chunks_count === chunks.length && isDeepStrictEqual(previousIds, ids)) continue;
      const [updated] = await db.execute(`UPDATE userDocuments SET chunks_count=?,vector_ids=?
        WHERE id=? AND user_id=1001 AND is_active=? AND text_content <=> ?`,
      [chunks.length, JSON.stringify(ids), document.id, document.is_active, document.text_content]);
      assert(updated.affectedRows === 1, "Private fixture changed during indexing");
    }
    await db.commit();
    const summary = {...result, model: MODEL, sharedDocuments: knowledge.length,
      privateDocuments: documents.filter(row => row.is_active).length};
    const temporary = path.join(directory, `index-demo-results-${randomUUID()}.tmp`);
    await fs.writeFile(temporary, JSON.stringify(summary, null, 2) + "\n", {mode: 0o600, flag: "wx"});
    await fs.rename(temporary, path.join(directory, "index-demo-results.json"));
    console.log(JSON.stringify(summary));
  } catch (error) {
    if (db) await db.rollback().catch(() => {});
    throw error;
  } finally {
    if (db) {
      if (locked) await db.execute("SELECT RELEASE_LOCK(?)", [LOCK_NAME]).catch(() => {});
      await db.end();
    }
  }
}

module.exports={MODEL,DIMENSIONS,OWNER,SHARED,PRIVATE,LIMITS,configuration,projectDirectory,point,sharedPoints,privatePoints,split,owned,approvedLegacy,plan,reconcile,loadPrivate,acquireLock};
if (require.main === module) main().catch(error => {
  let message = String(error.message).replace(/sk-[\w-]+/g, "[redacted]");
  if (process.env.INVESTOR_DEMO_EMBEDDINGS_KEY) {
    message = message.split(process.env.INVESTOR_DEMO_EMBEDDINGS_KEY).join("[redacted]");
  }
  console.error("Demo indexing failed:", message.slice(0, 200));
  process.exitCode = 1;
});
