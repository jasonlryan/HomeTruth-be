module.exports = {
  async up(q, S) {
    // Each operation is independently resumable after MySQL auto-committed DDL.
    let columns = await q.describeTable('quote_requests');
    if (!columns.source_cycle) await q.addColumn('quote_requests', 'source_cycle', { type: S.STRING(64), allowNull: false, defaultValue: 'survey' });
    if (!columns.source_kind) await q.addColumn('quote_requests', 'source_kind', { type: S.STRING(24), allowNull: false, defaultValue: 'survey' });
    if (!columns.source_item_id) await q.addColumn('quote_requests', 'source_item_id', { type: S.INTEGER, allowNull: true, references: { model: 'home_items', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
    const indexes = await q.showIndex('quote_requests');
    if (!indexes.some(index => index.name === 'quote_request_owner_cycle')) await q.addIndex('quote_requests', ['created_by_user_id', 'property_id', 'task_id', 'source_cycle'], { unique: true, name: 'quote_request_owner_cycle' });
    if (indexes.some(index => index.name === 'quote_request_owner_task')) await q.removeIndex('quote_requests', 'quote_request_owner_task');
    // Preserve the original foreign key; only relax nullability for service sources.
    await q.sequelize.query('ALTER TABLE `quote_requests` MODIFY `evidence_source_id` INTEGER NULL');
  },
  async down(q) {
    const [rows] = await q.sequelize.query("SELECT id FROM quote_requests WHERE source_kind <> 'survey' OR evidence_source_id IS NULL LIMIT 1");
    if (rows.length) throw new Error('Service quote records exist; rollback would lose their source. Preserve or explicitly remove them first.');
    await q.sequelize.query('ALTER TABLE `quote_requests` MODIFY `evidence_source_id` INTEGER NOT NULL');
    const columns = await q.describeTable('quote_requests');
    const indexes = await q.showIndex('quote_requests');
    if (!indexes.some(index => index.name === 'quote_request_owner_task')) await q.addIndex('quote_requests', ['created_by_user_id', 'property_id', 'task_id'], { unique: true, name: 'quote_request_owner_task' });
    if (indexes.some(index => index.name === 'quote_request_owner_cycle')) await q.removeIndex('quote_requests', 'quote_request_owner_cycle');
    if (columns.source_cycle) await q.removeColumn('quote_requests', 'source_cycle');
    if (columns.source_item_id) await q.removeColumn('quote_requests', 'source_item_id');
    if (columns.source_kind) await q.removeColumn('quote_requests', 'source_kind');
  },
};
