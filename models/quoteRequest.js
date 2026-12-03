const { DataTypes: S } = require('sequelize');
const db = require('../config/database');
const QuoteRequest = db.define('QuoteRequest', {
  id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
  property_id: { type: S.INTEGER, allowNull: false },
  task_id: { type: S.INTEGER, allowNull: false },
  created_by_user_id: { type: S.INTEGER, allowNull: false },
  source_cycle: { type: S.STRING(64), allowNull: false, defaultValue: 'survey' },
  source_kind: { type: S.STRING(24), allowNull: false, defaultValue: 'survey' },
  source_item_id: { type: S.INTEGER, allowNull: true },
  evidence_source_id: { type: S.INTEGER, allowNull: true },
  recipient_name: { type: S.STRING(180), allowNull: false },
  recipient_email: { type: S.STRING(254), allowNull: false },
  scope: { type: S.TEXT, allowNull: false },
  evidence_snapshot: { type: S.JSON, allowNull: false },
  revision: { type: S.INTEGER, allowNull: false, defaultValue: 1 },
  approved_revision: { type: S.INTEGER, allowNull: true },
  approved_by_user_id: { type: S.INTEGER, allowNull: true },
  approved_at: { type: S.DATE, allowNull: true },
  status: { type: S.STRING(24), allowNull: false, defaultValue: 'draft' },
}, { tableName: 'quote_requests', underscored: true });
const QuoteDispatch = db.define('QuoteDispatch', {
  id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
  quote_request_id: { type: S.INTEGER, allowNull: false },
  request_key: { type: S.STRING(64), allowNull: false },
  revision: { type: S.INTEGER, allowNull: false },
  outcome: { type: S.STRING(24), allowNull: false },
  payload: { type: S.JSON, allowNull: false },
  reconciled_outcome: { type: S.STRING(24), allowNull: true },
  reconciled_at: { type: S.DATE, allowNull: true },
}, { tableName: 'quote_dispatches', underscored: true });
const ContractorQuotation = db.define('ContractorQuotation', {
  id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
  quote_request_id: { type: S.INTEGER, allowNull: false, unique: true },
  dispatch_id: { type: S.INTEGER, allowNull: false },
  recipient_name: { type: S.STRING(180), allowNull: false },
  recipient_email: { type: S.STRING(254), allowNull: false },
  amount: { type: S.DECIMAL(12, 2), allowNull: false },
  currency: { type: S.CHAR(3), allowNull: false },
  vat_statement: { type: S.STRING(255), allowNull: true },
  valid_until: { type: S.DATEONLY, allowNull: true },
  scope: { type: S.TEXT, allowNull: false },
  synthetic: { type: S.BOOLEAN, allowNull: false, defaultValue: true },
}, { tableName: 'contractor_quotations', underscored: true });
module.exports = { QuoteRequest, QuoteDispatch, ContractorQuotation };
