const test = require('node:test');
const assert = require('node:assert/strict');
const query = require('../services/documentLibraryQuery');

test('library defaults, stable sorting and malformed parameters', () => {
  assert.deepEqual(query({ search: '   ' }), {
    where: {}, limit: 10, offset: 0, order: [['processedAt', 'DESC'], ['id', 'DESC']],
  });
  for (const input of [{ page: '-1' }, { limit: '0' }, { search: ['x'] }, { category: {} }]) {
    assert.equal(query(input), null);
  }
});

// Set HT370_MYSQL_PORT to the loopback port of an isolated MySQL 8 fixture.
test('shared library search, full text downloads and isolated owner previews', { skip: !process.env.HT370_MYSQL_PORT }, async t => {
  const port = Number(process.env.HT370_MYSQL_PORT);
  assert.ok(Number.isInteger(port) && port > 1024 && port !== 3306);
  Object.assign(process.env, {
    NODE_ENV: 'test', PORT: '0', DB_HOST: '127.0.0.1', DB_PORT: String(port),
    DB_NAME: 'ht370_test', DB_USER: 'fixture', DB_PASSWORD: 'fixture',
    JWT_SECRET: 'fixture', SENDGRID_API_KEY: 'fixture', OPENAI_API_KEY: 'fixture',
    FRONTEND_URL: 'fixture', APP_NAME: 'fixture', SERVER_BASE_URL: 'fixture',
    AGENCY_REF: 'fixture', CLIENT_ID: 'fixture', CLIENT_SECRET: 'fixture',
    QDRANT_URL: 'http://127.0.0.1:1', AUTO_SYNC_DB: 'false',
  });
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const { Document, User, UserDocument } = require('../models');

  for (const model of [Document, User, UserDocument]) await model.sync();
  const app = express();
  app.use('/api/documents', require('../routes/documentRoutes'));
  let renderImage = true;
  t.mock.method(require('pdf2pic'), 'fromPath', () => async () => renderImage ? { base64: 'YQ==' } : {});
  app.use('/api/user-documents', require('../routes/userDocumentRoutes'));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  const owner = await User.create({ email: 'admin@example.invalid', role: 'admin', password: 'fixture' });
  const token = jwt.sign({ id: owner.id, role: 'admin' }, process.env.JWT_SECRET);
  const sessionId = require('node:crypto').randomUUID();
  t.after(async () => {
    await UserDocument.destroy({ where: { user_id: owner.id } });
    await Document.destroy({ where: { sessionId } });
    await owner.destroy();
  });
  t.after(() => User.sequelize.close());
  const privateDoc = await UserDocument.create({ user_id: owner.id, name: 'HiddenOnly Boiler', file_path: 'fixture', file_type: 'pdf', file_size: 2 });
  const rows = await Document.bulkCreate(Array.from({ length: 25 }, (_, i) => ({
    sessionId, filename: 'fixture.pdf', originalName: 'guide.pdf', fileType: '.pdf', fileSize: 1,
    title: i < 12 ? 'Boiler' : 'Roof', processedAt: new Date('2026-01-01'),
    entryMethod: 'file_upload', category: i < 2 ? 'Heating' : 'General',
    ...(i === 0 ? {
      title: 'Boiler Winter', documentId: 'DOC-UNIQUE', tags: ['Boiler', 'Pipework', '50%!_'],
      source: "Owner's guide", url: 'https://www.example.invalid/guide',
      filename: 'stored-file.pdf', originalName: 'original-file.pdf',
    } : {}),
  })));
  async function list(search, params = {}, status = 200) {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/documents/documents?';
    const res = await fetch(url + new URLSearchParams({ search, ...params }), {
      headers: status === 401 ? {} : { authorization: token },
    });
    assert.equal(res.status, status);
    return (await res.json()).data;
  }
  await list('winter', {}, 401);
  await list('winter', { page: '0' }, 400);
  const last = await list(' ', { page: 3 });
  assert.equal(last.total_count, 25);
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = (path, auth = token) => fetch(base + path, {
    headers: auth ? { authorization: auth } : {},
  });
  const member = jwt.sign({ id: owner.id + 1, role: 'user' }, process.env.JWT_SECRET);
  const text = 'Résumé — guidance\n'.repeat(120);
  const privatePath = '/api/user-documents/' + privateDoc.id + '/preview';
  assert.equal((await get(privatePath)).status, 404); // missing file
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'ht-private-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = require('node:path').join(dir, 'fixture.pdf');
  fs.writeFileSync(file, 'fixture');
  await privateDoc.update({ file_path: file, file_type: '.pdf', text_content: text });
  assert.equal((await get(privatePath, null)).status, 401);
  assert.equal((await get(privatePath, member)).status, 404);
  const readPreview = async () => (await (await get(privatePath)).json()).data;
  assert.equal((await readPreview()).preview_image, 'data:image/png;base64,YQ==');
  renderImage = false;
  const fallbackText = await readPreview();
  assert.equal(fallbackText.preview_content, text.slice(0, 2000) + '...');
  assert.equal(fallbackText.has_more_content, true);
  assert.equal(fallbackText.has_full_content, true);
  await privateDoc.update({ file_type: '.docx', text_content: 'short' });
  assert.equal((await readPreview()).has_more_content, false);
  await privateDoc.update({ file_type: '.jpg', text_content: null });
  assert.equal((await readPreview()).has_full_content, false);
  await privateDoc.update({ is_active: false });
  assert.equal((await get(privatePath)).status, 404);
  const item = '/api/documents/documents/' + rows[0].id;
  await rows[0].update({ textContent: text });
  const detail = (await (await get(item)).json()).data;
  const preview = (await (await get(item + '/preview')).json()).data;
  assert.equal(detail.textContent, text);
  assert.equal(preview.preview, text.slice(0, 500) + '...');
  assert.equal(preview.has_more_content, true);
  assert.equal((await get(item + '/preview?preview_length=bad')).status, 400);
  const complete = (await (await get(item + '/preview?preview_length=4000')).json()).data;
  assert.equal(complete.has_more_content, false);
  assert.equal(complete.preview, text);
  assert.equal(preview.document_hash, detail.document_hash);
  assert.equal(preview.source_url, 'example.invalid');
  const download = item + '/download';
  const result = await get(download);
  assert.equal(result.status, 200);
  assert.match(result.headers.get('content-type'), /^text\/plain/);
  assert.match(result.headers.get('content-disposition'), /^attachment/);
  assert.equal(await result.text(), text);
  assert.equal((await get(download, member)).status, 403);
  assert.equal((await get(download, null)).status, 401);
  const noActor = jwt.sign({ role: 'admin' }, process.env.JWT_SECRET);
  assert.equal((await get(download, noActor)).status, 401);
  assert.equal((await get(item + 'junk/download')).status, 400);
  assert.equal((await get('/api/documents/documents/' + rows[1].id + '/download')).status, 404);
  const listed = (await list('winter')).documents[0];
  assert.equal(listed.text_available, true);
  assert.equal(listed.textContent, undefined);
  assert.equal(last.documents.at(-2).text_available, false);
  for (const entry of [detail, preview]) {
    for (const field of ['document_id', 'document_hash', 'mime_type', 'source_url', 'tags', 'processed_at_formatted']) {
      assert.deepEqual(entry[field], listed[field], field);
    }
  }
  for (const [fileType, entryMethod] of [['.docx','file_upload'], ['.txt','file_upload'],
    ['.html','url_scrape'], ['.txt','manual_entry']]) {
    await rows[0].update({ fileType, entryMethod });
    assert.equal(await (await get(download)).text(), text);
  }
  await rows[0].update({ fileType: ".pdf", entryMethod: "file_upload" });  assert.equal(last.documents.at(-1).id, rows[0].id);
  for (const value of ['  WiNter ', 'doc-unique', 'PIPEwork', "owner's", 'example.invalid',
    'stored-file', 'original-file', '%', '_', '50%!_']) {
    const data = await list(value);
    assert.equal(data.total_count, 1, value);
    assert.equal(data.documents[0].id, rows[0].id);
  }
  assert.equal((await list(last.documents.at(-1).document_hash)).total_count, 0);
  const fallback = await list(last.documents.at(-2).document_hash.toUpperCase());
  assert.deepEqual(fallback.documents.map(row => row.id), [rows[1].id]);
  assert.equal((await list('HiddenOnly')).total_count, 0);
  assert.equal((await list('heating')).total_count, 2);
  assert.equal((await list('boiler', { category: 'Heating', entryMethod: 'file_upload' })).total_count, 2);
  assert.equal((await list('boiler', { entryMethod: 'manual_entry' })).total_count, 0);
  const first = await list('boiler');
  const second = await list('boiler', { page: 2 });
  assert.equal(first.total_count, 12);
  assert.equal(first.total_pages, 2);
  assert.equal(first.documents.length, 10);
  assert.equal(second.documents.length, 2);
  assert.deepEqual([...first.documents, ...second.documents].map(d => d.id), rows.slice(0, 12).reverse().map(d => d.id));

  // Exercise real multipart parsing, persistence and listing without external indexing.
  const vectors = require('../services/vectorStore');
  t.mock.method(vectors, 'storeDocuments', async chunks => chunks.length);
  const form = new FormData();
  form.append('document', new Blob(['New boiler guidance.'], { type: 'text/plain' }), 'new-guide.txt');
  form.append('title', 'New Boiler Guide');
  form.append('tags', JSON.stringify(['FreshTag']));
  form.append('documentId', sessionId);
  const upload = await fetch('http://127.0.0.1:' + server.address().port + '/api/documents/knowledge', {
    method: 'POST', headers: { authorization: token }, body: form,
  });
  try {
    assert.equal(upload.status, 200);
    assert.equal((await list('boiler')).total_count, 13);
    assert.equal((await list('freshtag')).documents[0].document_id, sessionId);
    assert.equal(await UserDocument.count({ where: { user_id: owner.id } }), 1);
  } finally {
    await Document.destroy({ where: { documentId: sessionId } });
  }
});
