const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the actual controller and link service without connecting to providers/MySQL.
function load(relative, dependencies) {
  const filename = path.join(__dirname, '..', relative);
  const module = { exports: {} };
  vm.runInNewContext('(function(require,module,exports,__dirname){' + fs.readFileSync(filename, 'utf8') + '\n})', { console: { log() {}, error() {} } }, { filename })(
    name => name in dependencies ? dependencies[name] : ["./propertyAccess", "./propertyReadPermission"].includes(name) ? require("../services/" + name.slice(2)) : require(name), module, module.exports, path.dirname(filename));
  return module.exports;
}
function fixture(options = {}) {
  let permission = options.permission === undefined ? 'manage' : options.permission;
  let nextId = 0;
  const committed = [], vectors = new Set(), files = new Set(['good.pdf', 'bad.pdf']);
  const transactions = [];
  const db = { transaction: async () => {
    const tx = { rows: [], links: [], finished: false,
      commit: async () => { committed.push(...tx.rows); tx.finished = 'commit'; if (options.commitAckFails) throw Error('Lost commit acknowledgement'); },
      rollback: async () => { tx.rows = []; tx.links = []; tx.finished = 'rollback'; } };
    transactions.push(tx); return tx;
  } };
  const Document = {
    create: async (values, { transaction }) => {
      const row = { id: ++nextId, ...values, update: async (values, supplied) => {
        assert.equal(supplied?.transaction, undefined);
        assert.equal(transaction.finished, 'commit');
        if (options.updateFails) throw Error('update unavailable');
        Object.assign(row, values);
      } };
      transaction.rows.push(row); return row;
    },
    findOne: async ({ where, transaction }) => (transaction ? transaction.rows : committed).find(row => row.id === where.id && row.user_id === where.user_id && !options.foreignOwner)
  };
  const link = load('services/propertyDocumentService.js', {
    '../models': { UserDocument: Document,
      PropertyPerson: { findOne: async ({ where }) => {
        assert.equal(where.user_id, 7); assert.equal(where.property_id, 10);
        return permission ? { relationship_status: 'active', permission_level: permission } : null;
      } },
      PropertyDocument: { findOne: async () => null, create: async (values, { transaction }) => {
        if (options.linkFails) throw Error('link unavailable');
        const row = { id: 20, ...values }; transaction.links.push(row); return row;
      } }
    }, './pilotAnalyticsService': options.analytics || { recordEventSilently: async () => null }
  });
  const { UserDocumentController } = load('Controllers/userDocumentController.js', {
    fs: { existsSync: name => files.has(name), unlinkSync: name => { if (options.fileCleanupFails) throw Error('Cannot remove file'); files.delete(name); } },
    '../models': { UserDocument: Document }, '../config/database': db,
    '../services/propertyDocumentService': link,
    '../services/userDocumentAnalysisService': { analyzeDocument: async () => ({ doc_type: 'other' }) },
    '../utils/documentProcessor': { processFile: async (file) => {
      if (file === 'bad.pdf') throw Error('Unreadable file');
      if (options.revokeDuringProcessing) permission = 'read';
      return 'Document evidence';
    } },
    '../services/userDocumentVectorService': {
      storeDocumentChunks: async (_, metadata) => {
        assert.equal(transactions.every(tx => tx.finished === 'commit'), true);
        vectors.add(metadata.document_id);
        if (options.vectorFails) throw Error('vector unavailable');
        return { vectorIds: ['chunk'], complete: true };
      },
      deleteDocumentChunks: async (id, userId) => { assert.equal(userId, 7); vectors.delete(id); }
    }, 'pdf-parse': {}, pdf2pic: {}
  });
  return { committed, files, transactions, vectors, link,
    upload: async (propertyId = 10, names = ['good.pdf']) => {
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
      await UserDocumentController.uploadDocuments({ user: { id: 7 }, body: { propertyId }, files: names.map(name => ({ path: name, originalname: name, size: 12 })) }, res);
      return res;
    }
  };
}
test('property upload commits the owned document and link; global upload stays owned and unlinked', async () => {
  for (const propertyId of [10, null]) {
    const f = fixture(); const res = await f.upload(propertyId);
    assert.equal(res.body.success, true); assert.equal(f.committed.length, 1);
    assert.equal(f.committed[0].user_id, 7);
    assert.equal(res.body.data.documents[0].chunks_count, 1);
    assert.equal(res.body.data.documents[0].search_index_available, true);
    assert.equal(res.body.data.documents[0].search_index_complete, true); assert.equal(f.files.has('good.pdf'), true);
    assert.equal(f.transactions[0].links.length, propertyId ? 1 : 0);
    assert.equal(Boolean(res.body.data.documents[0].property_link), Boolean(propertyId));
  }
});
test('missing membership and read-only permission reject before processing or document creation', async () => {
  for (const [permission, status] of [[null, 404], ['read', 403]]) {
    const f = fixture({ permission }); const res = await f.upload();
    assert.equal(res.statusCode, status); assert.equal(f.transactions.length, 0);
    assert.equal(f.committed.length, 0); assert.equal(f.files.has('good.pdf'), false);
  }
});
test('permission revocation, owner mismatch and link failure leave no record or vectors', async () => {
  for (const options of [{ revokeDuringProcessing: true }, { foreignOwner: true }, { linkFails: true }]) {
    const f = fixture(options); const res = await f.upload();
    assert.equal(res.statusCode, 422); assert.equal(res.body.success, false);
    assert.equal(res.body.data.results[0].status, 'error');
    assert.equal(f.transactions[0].finished, 'rollback'); assert.equal(f.committed.length, 0);
    assert.equal(f.vectors.size, 0); assert.equal(f.files.has('good.pdf'), false);
  }
});
test('index metadata failure keeps the committed file and link while compensating vectors', async () => {
  const f = fixture({ updateFails: true }); const res = await f.upload();
  assert.equal(res.statusCode, 200); assert.equal(f.committed.length, 1);
  assert.equal(f.transactions[0].links.length, 1); assert.equal(f.vectors.size, 0);
  assert.equal(f.files.has('good.pdf'), true);
  assert.equal(res.body.data.documents[0].search_index_available, false);
});
test('mixed batch reports failure while preserving the successful record and file', async () => {
  const f = fixture(); const res = await f.upload(10, ['bad.pdf', 'good.pdf']);
  assert.equal(res.statusCode, 200); assert.equal(res.body.success, true);
  assert.equal(res.body.data.documents.length, 1); assert.equal(f.committed.length, 1);
  assert.equal(res.body.data.results[0].status, 'error'); assert.equal(res.body.data.results[1].status, 'success');
  assert.equal(f.files.has('bad.pdf'), false); assert.equal(f.files.has('good.pdf'), true);
});

test('search provider outage preserves accepted file and link without claiming indexed evidence', async () => {
  const f = fixture({ vectorFails: true }); const res = await f.upload();
  assert.equal(res.statusCode, 200); assert.equal(res.body.success, true);
  assert.equal(f.committed.length, 1); assert.equal(f.transactions[0].links.length, 1);
  assert.equal(f.files.has('good.pdf'), true); assert.equal(f.vectors.size, 0);
  assert.equal(res.body.data.documents[0].chunks_count, 0);
  assert.equal(res.body.data.documents[0].search_index_available, false);
  assert.equal(res.body.data.results[0].search_index_available, false);
});

test('vector chunk counts include only acknowledged writes, including partial provider failure', async () => {
  let sequence = 0;
  const service = load('services/userDocumentVectorService.js', {
    uuid: { v4: () => `chunk-${++sequence}` },
    '../config/qdrant': { qdrantClient: { upsert: async (_, body) => {
      if (body.points[0].id === 'chunk-1') throw Error('Qdrant unavailable');
    } } },
    './openaiEmbeddingService': { generateEmbedding: async () => [1] },
    '../utils/textSplitter': { splitText: () => ['first', 'second'] },
    '../config/env': { qdrant: { userDocumentsCollection: 'test' } }
  });
  const ids = await service.storeDocumentChunks('evidence', { document_id: 1, user_id: 7 });
  assert.equal(ids.length, 1); assert.equal(ids[0], 'chunk-2');
  sequence = 0;
  const coverage = await service.storeDocumentChunks('evidence', { document_id: 1, user_id: 7 }, { includeCoverage: true });
  assert.equal(coverage.vectorIds.length, 1); assert.equal(coverage.complete, false);
});

test('lost commit acknowledgement preserves artifacts and reports an uncertain outcome', async () => {
  const f = fixture({ commitAckFails: true }); const res = await f.upload();
  assert.equal(res.body.success, false); assert.equal(f.committed.length, 1);
  assert.equal(f.files.has('good.pdf'), true); assert.equal(f.vectors.size, 0);
  assert.match(res.body.data.results[0].error, /Refresh your documents/);
});
test('file cleanup failure cannot delete earlier successful batch entries', async () => {
  const f = fixture({ fileCleanupFails: true }); const res = await f.upload(10, ['good.pdf', 'bad.pdf']);
  assert.equal(res.statusCode, 200); assert.equal(res.body.data.documents.length, 1);
  assert.equal(f.committed.length, 1); assert.equal(f.files.has('good.pdf'), true);
  assert.equal(res.body.data.results.length, 2);
});

test('search excludes inactive, foreign, orphaned and unrecorded vector chunks; SQL failure closes access', async () => {
  let sqlFailure = false;
  const payload = id => ({ document_id: id, user_id: 7, text: 'evidence' });
  const service = load('services/userDocumentVectorService.js', {
    uuid: {}, './openaiEmbeddingService': {}, '../utils/textSplitter': {},
    '../config/env': { qdrant: { userDocumentsCollection: 'test' } },
    '../config/qdrant': { qdrantClient: { search: async () => [1, 2, 3, 4, 5].map(id => ({ id: `chunk-${id}`, payload: payload(id) })) } },
    '../models': { UserDocument: { findAll: async ({ where }) => {
      assert.equal(where.user_id, 7); assert.equal(where.is_active, true);
      if (sqlFailure) throw Error('SQL unavailable');
      // Rows 2/3/4 represent deleted, foreign-owned and absent documents respectively.
      return [{ id: 1, vector_ids: JSON.stringify(['chunk-1']) }, { id: 5, vector_ids: [] }];
    } } }
  });
  const results = await service.searchUserDocumentsByEmbedding([1], 7);
  assert.equal(results.length, 1); assert.equal(results[0].id, 'chunk-1');
  sqlFailure = true;
  assert.equal((await service.searchUserDocumentsByEmbedding([1], 7)).length, 0);
});
test('SQL property recheck supports later-linked global uploads and fails closed after revocation', async () => {
  let revoked = false;
  const service = load('services/userDocumentVectorService.js', {
    uuid: {}, './openaiEmbeddingService': {}, '../utils/textSplitter': {},
    '../config/env': { qdrant: { userDocumentsCollection: 'test' } },
    '../config/qdrant': { qdrantClient: { search: async (_, query) => {
      assert.equal(query.filter.must.some(clause => clause.key === 'property_id'), false);
      return [{ id: 'chunk', payload: { document_id: 1, user_id: 7, text: 'evidence' } }];
    } } },
    '../models': { UserDocument: { findAll: async () => [{ id: 1, vector_ids: ['chunk'] }] } },
    './propertyDocumentService': { listAccessibleDocumentIds: async (userId, propertyId, ids) => {
      assert.equal(userId, 7); assert.equal(propertyId, 10);
      if (revoked) throw Error('Property access revoked');
      assert.equal(ids[0], 1); return [1];
    } }
  });
  const filters = { documentIds: [1], accessPropertyId: 10 };
  assert.equal((await service.searchUserDocumentsByEmbedding([1], 7, filters)).length, 1);
  revoked = true;
  assert.equal((await service.searchUserDocumentsByEmbedding([1], 7, filters)).length, 0);
});
test('unified property retrieval passes live SQL scope without demanding a property vector tag', async () => {
  let received;
  const service = load('services/unifiedRetrievalService.js', {
    './propertyContextSourceAccess': {},
    sequelize: { Op: {} }, '../models': {}, './vectorStore': {},
    './openaiEmbeddingService': { generateEmbedding: async () => [1] },
    './userDocumentVectorService': { searchUserDocumentsByEmbedding: async (_, userId, filters) => {
      assert.equal(userId, 7); received = filters; return [];
    } }
  });
  service.buildPropertyContext = async () => ({ linkedUserDocumentIds: [1], hasContext: false });
  await service.assembleAssistantContext({ query: 'survey', userId: 7, propertyId: 10, includeGeneralKnowledge: false });
  assert.equal(received.accessPropertyId, 10); assert.equal(received.documentIds[0], 1);
  assert.equal(received.propertyId, undefined);
});

test('candidate link recheck uses shared read permission and fetches only requested link IDs', async () => {
  let permission = 'read'; let calls = 0;
  const service = load('services/propertyDocumentService.js', {
    '../models': { UserDocument: {},
      PropertyPerson: { findOne: async () => permission ? { relationship_status: 'active', permission_level: permission } : null },
      PropertyDocument: { findAll: async ({ where, attributes }) => {
        calls++; assert.equal(where.property_id, 10); assert.equal(where.user_document_id[0], 22);
        assert.equal(where.is_active, true); assert.equal(attributes.length, 1); assert.equal(attributes[0], 'user_document_id');
        return [{ user_document_id: 22 }];
      } }
    }, './pilotAnalyticsService': {recordEventSilently: async () => null}
  });
  assert.equal((await service.listAccessibleDocumentIds(7, 10, [22]))[0], 22);
  permission = null;
  await assert.rejects(service.listAccessibleDocumentIds(7, 10, [22]), { statusCode: 404 });
  assert.equal(calls, 1);
});

test('a failed pilot event leaves the owned upload and link committed', async t => {
  const analytics = load('services/pilotAnalyticsService.js', {
    '../models': {}, sequelize: require('sequelize'),
  });
  const record = t.mock.method(analytics, 'recordEvent', async () => { throw Error('offline'); });
  const f = fixture({ analytics });
  const res = await f.upload();
  assert.equal(res.body.success, true);
  assert.equal(f.committed.length, 1);
  assert.equal(f.transactions[0].links.length, 1);
  const [payload, options] = record.mock.calls[0].arguments;
  assert.equal(payload.eventName, 'document_linked');
  assert.equal(payload.userId, 7);
  assert.equal(payload.propertyId, 10);
  assert.equal(options.transaction, f.transactions[0]);
});
