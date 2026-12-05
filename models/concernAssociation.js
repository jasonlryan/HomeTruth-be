"use strict";
const { DataTypes: D } = require("sequelize");
const db = require("../config/database");
module.exports = db.define(
  "ConcernAssociation",
  {
    id: { type: D.STRING(36), primaryKey: true },
    property_id: { type: D.INTEGER, allowNull: false },
    concern_id: { type: D.STRING(36), allowNull: false },
    revision: { type: D.INTEGER, allowNull: false },
    content: { type: D.JSON, allowNull: false },
  },
  { tableName: "concern_associations", underscored: true, timestamps: true },
);
