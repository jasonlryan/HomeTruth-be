module.exports = {
  async up(q, S) {
    const id = () => ({ type: S.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false });
    const fk = table => ({ type: S.INTEGER, allowNull: false, references: { model: table, key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
    const str = n => ({ type: S.STRING(n), allowNull: false });
    const timestamps = () => ({ created_at: { type: S.DATE, allowNull: false }, updated_at: { type: S.DATE, allowNull: false } });
    await q.createTable('quote_requests', {
      id: id(), property_id: fk('properties'), task_id: fk('property_tasks'), created_by_user_id: fk('users'), evidence_source_id: fk('evidence_sources'),
      recipient_name: str(180), recipient_email: str(254), scope: { type: S.TEXT, allowNull: false }, evidence_snapshot: { type: S.JSON, allowNull: false },
      revision: { type: S.INTEGER, allowNull: false, defaultValue: 1 }, approved_revision: { type: S.INTEGER, allowNull: true },
      approved_by_user_id: { ...fk('users'), allowNull: true }, approved_at: { type: S.DATE, allowNull: true }, status: { ...str(24), defaultValue: 'draft' }, ...timestamps(),
    });
    await q.addIndex('quote_requests', ['created_by_user_id', 'property_id', 'task_id'], { unique: true, name: 'quote_request_owner_task' });
    await q.createTable('quote_dispatches', { id: id(), quote_request_id: fk('quote_requests'), request_key: str(64), revision: { type: S.INTEGER, allowNull: false }, outcome: str(24), reconciled_outcome: { type: S.STRING(24), allowNull: true }, reconciled_at: { type: S.DATE, allowNull: true }, payload: { type: S.JSON, allowNull: false }, ...timestamps() });
    await q.addIndex('quote_dispatches', ['quote_request_id', 'request_key'], { unique: true, name: 'quote_dispatch_retry' });
    await q.createTable('contractor_quotations', { id: id(), quote_request_id: { ...fk('quote_requests'), unique: true }, dispatch_id: fk('quote_dispatches'), recipient_name: str(180), recipient_email: str(254), amount: { type: S.DECIMAL(12, 2), allowNull: false }, currency: { type: S.CHAR(3), allowNull: false }, vat_statement: { type: S.STRING(255), allowNull: true }, valid_until: { type: S.DATEONLY, allowNull: true }, scope: { type: S.TEXT, allowNull: false }, synthetic: { type: S.BOOLEAN, allowNull: false, defaultValue: true }, ...timestamps() });
  },
  async down(q) {
    await q.dropTable('contractor_quotations');
    await q.dropTable('quote_dispatches');
    await q.dropTable('quote_requests');
  },
};
