"use strict";
const { DataTypes: D } = require("sequelize");
const db = require("../config/database");
module.exports = db.define(
  "ConcernAssociationRevision",
  {
    id: { type: D.STRING(36), primaryKey: true },
    association_id: { type: D.STRING(36), allowNull: false },
    property_id: { type: D.INTEGER, allowNull: false },
    concern_id: { type: D.STRING(36), allowNull: false },
    revision: { type: D.INTEGER, allowNull: false },
    content: { type: D.JSON, allowNull: false },
    reviewed_by_user_id: { type: D.INTEGER, allowNull: false },
    idempotency_key: { type: D.STRING(191), allowNull: false },
    request_digest: { type: D.STRING(64), allowNull: false },
  },
  {
    tableName: "concern_association_revisions",
    underscored: true,
    timestamps: true,
    indexes: [
      { unique: true, fields: ["association_id", "revision"] },
      { unique: true, fields: ["property_id", "reviewed_by_user_id", "idempotency_key"] },
    ],
  },
);
