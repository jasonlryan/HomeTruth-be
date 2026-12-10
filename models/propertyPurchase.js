const { DataTypes: D } = require("sequelize");
module.exports = require("../config/database").define(
  "PropertyPurchase",
  {
    id: { type: D.INTEGER, primaryKey: true, autoIncrement: true },
    property_id: { type: D.INTEGER, allowNull: false },
    reported_by_user_id: { type: D.INTEGER, allowNull: false },
    idempotency_key: { type: D.STRING(36), allowNull: false },
    request_hash: { type: D.STRING(64), allowNull: false },
    label: { type: D.STRING(180), allowNull: false },
    reported_buyer_name: D.STRING(180),
    reported_purchased_on: D.DATEONLY,
    title_number: D.STRING(80),
    property_document_id: D.INTEGER,
    evidence_source_id: D.INTEGER,
    version: { type: D.INTEGER, allowNull: false, defaultValue: 1 },
  },
  { tableName: "property_purchases", underscored: true, timestamps: true },
);
