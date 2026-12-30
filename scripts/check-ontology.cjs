'use strict';
// Compare the Admin atlas with a migrated, disposable MySQL schema. No application boot or sync.
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');

function compare(atlas, columns, keys) {
  const expected = atlas.nodes.flatMap(table => table.columns.map(c =>
    [table.id, c.name, c.type, c.nullable].join('|')));
  const references = atlas.edges.map(e => [e.source, e.col, e.target, e.targetCol].join('|'));
  const errors = [];
  function check(label, left, right) {
    const a = new Set(left), b = new Set(right);
    for (const item of a) if (!b.has(item)) errors.push(label + ' missing in MySQL: ' + item);
    for (const item of b) if (!a.has(item)) errors.push(label + ' missing in atlas: ' + item);
  }
  check('column', expected, columns.map(row => row.join('|')));
  check('foreign key', references, keys.map(row => row.join('|')));
  return errors;
}

async function main() {
  const { APP_ENV, DB_HOST, DB_NAME, DB_PORT, DB_USER, DB_PASSWORD } = process.env;
  const port = Number(DB_PORT);
  if (APP_ENV !== 'test' || DB_HOST !== '127.0.0.1' || !/^(kan62_upgrade|\w+_test)$/.test(DB_NAME || '') ||
      !Number.isInteger(port) || port < 1024 || port > 65535 || [3306,3360,3375].includes(port)) {
    throw Error('Specify an isolated loopback test schema and port. See AGENTS.md.');
  }
  const folder = path.resolve(process.argv[2] || '../frontend', 'src/pages/ontology');
  const html = JSON.parse(fs.readFileSync(path.join(folder, 'database.json'), 'utf8'));
  // Read data only. Never execute scripts from the UI checkout with DB credentials.
  const match = html.match(/const DATA\s*=\s*(\{[\s\S]*?\});const NS=/);
  if (!match) throw Error('Database atlas DATA block missing');
  const atlas = JSON.parse(match[1]);
  const db = await mysql.createConnection({ host: DB_HOST, database: DB_NAME, port,
    user: DB_USER, password: DB_PASSWORD, rowsAsArray: true });
  try {
    await db.query('START TRANSACTION READ ONLY');
    const [columns] = await db.query('SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()');
    // Compare each composite key as one ordered relationship, never as independent columns.
    const [keys] = await db.query(`
      SELECT TABLE_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY ORDINAL_POSITION SEPARATOR ', '),
             REFERENCED_TABLE_NAME, GROUP_CONCAT(REFERENCED_COLUMN_NAME ORDER BY ORDINAL_POSITION SEPARATOR ', ')
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
      GROUP BY TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME`);
    const errors = compare(atlas, columns, keys);
    if (errors.length) throw Error(errors.join('\n'));
    console.log('Atlas matches migrated MySQL:', atlas.nodes.length, 'tables,', columns.length, 'columns,', keys.length, 'foreign keys');
  } finally { await db.end(); }
}
module.exports = compare;
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
