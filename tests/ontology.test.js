const test = require('node:test');
const assert = require('node:assert/strict');
const compare = require('../scripts/check-ontology.cjs');

test('schema drift includes missing fields, nullability, types and composite key order', () => {
  const atlas = { nodes: [{ id: 'answers', columns: [{ name: 'user_id', type: 'int', nullable: 'NO' }] }],
    edges: [{ source: 'answers', col: 'home, user_id', target: 'members', targetCol: 'property, user' }] };
  const fields = [['answers', 'user_id', 'int', 'NO']];
  const keys = [['answers', 'home, user_id', 'members', 'property, user']];
  assert.deepEqual(compare(atlas, fields, keys), []);
  assert.match(compare(atlas, [], keys).join(), /missing in MySQL.*user_id/);
  assert.match(compare(atlas, [['answers','user_id','text','YES']], keys).join(), /missing in atlas/);
  assert.match(compare(atlas, fields, [['answers','user_id, home','members','property, user']]).join(), /foreign key missing/);
});
