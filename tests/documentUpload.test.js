const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { libraryUpload, privateUpload } = require('../utils/documentUpload');

for (const [domain, createUpload, accepted, rejected] of [
  ['private', privateUpload, 'photo.JpG', 'notes.txt'],
  ['library', libraryUpload, 'notes.TXT', 'photo.jpg'],
]) {
  test(domain + ' enforces its own extensions, batch cleanup and size ceiling', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-upload-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const app = express();
    const receive = createUpload(dir).array('documents');
    app.post('/', (req, res) => receive(req, res, error => {
      if (error) return res.status(400).send(error.code || error.message);
      res.json(req.files.map(file => file.originalname));
    }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await require('node:events').once(server, 'listening');
    const send = async (names, size = 16) => {
      const body = new FormData();
      for (const name of names) body.append('documents', new Blob([Buffer.alloc(size)]), name);
      return fetch('http://127.0.0.1:' + server.address().port, { method: 'POST', body });
    };
    const valid = ['survey.pdf', 'letter.docx', accepted];
    assert.deepEqual(await (await send(valid)).json(), valid);
    const before = fs.readdirSync(dir);
    assert.equal(before.length, valid.length);
    assert.match(await (await send([rejected])).text(), /Unsupported file type/);
    assert.equal((await send([accepted, 'unsafe.exe'])).status, 400);
    assert.equal(await (await send([accepted], 10 * 1024 * 1024 + 1)).text(), 'LIMIT_FILE_SIZE');
    assert.deepEqual(fs.readdirSync(dir), before);
  });
}
