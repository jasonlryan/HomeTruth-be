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
    name => name in dependencies ? dependencies[name] : require(name), module, module.exports, path.dirname(filename));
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
        assert.equal(supplied.transaction, transaction);
        if (options.updateFails) throw Error('update unavailable');
        Object.assign(row, values);
      } };
      transaction.rows.push(row); return row;
    },
    findOne: async ({ where, transaction }) => transaction.rows.find(row => row.id === where.id && row.user_id === where.user_id && !options.foreignOwner)
  };
  const link = load('services/propertyDocumentService.js', {
    '../models': { UserDocument: Document,
      PropertyPerson: { findOne: async ({ where }) => {
        assert.equal(where.user_id, 7); assert.equal(where.property_id, 10);
        return permission ? { permission_level: permission } : null;
      } },
      PropertyDocument: { findOne: async () => null, create: async (values, { transaction }) => {
        if (options.linkFails) throw Error('link unavailable');
        const row = { id: 20, ...values }; transaction.links.push(row); return row;
      } }
    }, './pilotAnalyticsService': { recordEvent: async () => {} }
  });
  const multer = () => ({}); multer.diskStorage = () => ({});
  const { UserDocumentController } = load('Controllers/userDocumentController.js', {
    fs: { existsSync: name => files.has(name), unlinkSync: name => { if (options.fileCleanupFails) throw Error('Cannot remove file'); files.delete(name); } },
    multer, '../models': { UserDocument: Document }, '../config/database': db,
    '../services/propertyDocumentService': link,
    '../services/userDocumentAnalysisService': { analyzeDocument: async () => ({ doc_type: 'other' }) },
    '../utils/documentProcessor': { processFile: async (file) => {
      if (file === 'bad.pdf') throw Error('Unreadable file');
      if (options.revokeDuringProcessing) permission = 'read';
      return 'Document evidence';
    } },
    '../services/userDocumentVectorService': {
      storeDocumentChunks: async (_, metadata) => {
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
test('SQL update failure rolls back links/documents and compensates vectors', async () => {
  for (const options of [{ updateFails: true }]) {
    const f = fixture(options); const res = await f.upload();
    assert.equal(res.statusCode, 422); assert.equal(f.committed.length, 0);
    assert.equal(f.transactions[0].links.length, 0); assert.equal(f.vectors.size, 0);
    assert.equal(f.files.has('good.pdf'), false);
  }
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
  assert.equal(f.files.has('good.pdf'), true); assert.equal(f.vectors.size, 1);
  assert.match(res.body.data.results[0].error, /Refresh your documents/);
});
test('file cleanup failure cannot delete earlier successful batch entries', async () => {
  const f = fixture({ fileCleanupFails: true }); const res = await f.upload(10, ['good.pdf', 'bad.pdf']);
  assert.equal(res.statusCode, 200); assert.equal(res.body.data.documents.length, 1);
  assert.equal(f.committed.length, 1); assert.equal(f.files.has('good.pdf'), true);
  assert.equal(res.body.data.results.length, 2);
});
