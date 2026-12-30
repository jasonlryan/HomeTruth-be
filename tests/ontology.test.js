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

test('migrated personal records survive reload and reject missing references',
  { skip: process.env.KAN62_MYSQL_TEST !== 'yes' }, async () => {
    const db = await require('mysql2/promise').createConnection({
      host: '127.0.0.1', port: 3462, database: 'kan62_upgrade', user: 'kan62', password: process.env.DB_PASSWORD,
    });
    try {
      await db.beginTransaction();
      const [question] = await db.execute("INSERT INTO quiz_questions(question_text,type) VALUES('Priority?', 'text')");
      await db.execute('INSERT INTO quiz_answers(user_id,question_id,answer) VALUES(1,?,JSON_ARRAY(?))', [question.insertId,'Space']);
      await assert.rejects(db.execute('INSERT INTO quiz_answers(user_id,question_id) VALUES(1,-1)'),
        { code: 'ER_NO_REFERENCED_ROW_2' });
      const [budget] = await db.execute('INSERT INTO budget_calculations(user_id,is_saved,conversation_history) VALUES(1,1,?)',
        [JSON.stringify([{role:'assistant',content:'Location?'}])]);
      const [chat] = await db.execute("INSERT INTO chat_histories(user_id,userMessage,assistantReply) VALUES(1,'Question','Answer')");
      const [note] = await db.execute("INSERT INTO saved_notes(user_id,chat_history_id,user_message,assistant_reply) VALUES(1,?,'Question','Answer')", [chat.insertId]);
      const [rows] = await db.execute(`SELECT JSON_UNQUOTE(JSON_EXTRACT(a.answer,'$[0]')) answer,
          JSON_UNQUOTE(JSON_EXTRACT(b.conversation_history,'$[0].content')) prompt, c.assistantReply reply
        FROM users u JOIN quiz_answers a ON a.user_id=u.id
        JOIN budget_calculations b ON b.user_id=u.id AND b.is_saved=1
        JOIN saved_notes s ON s.user_id=u.id JOIN chat_histories c ON c.id=s.chat_history_id AND c.user_id=u.id
        WHERE u.id=1 AND a.question_id=? AND b.id=? AND s.id=?`, [question.insertId,budget.insertId,note.insertId]);
      assert.deepEqual(rows,[{answer:'Space',prompt:'Location?',reply:'Answer'}]);
    } finally {
      try { await db.rollback(); } finally { await db.end(); }
    }
  });
