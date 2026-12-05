"use strict";
const { DataTypes: D } = require("sequelize");
const db = require("../config/database");
module.exports = db.define(
  "PropertyConcern",
  {
    id: { type: D.STRING(36), primaryKey: true },
    property_id: { type: D.INTEGER, allowNull: false },
    title: { type: D.STRING(180), allowNull: false },
    archived_at: { type: D.DATE, allowNull: true },
    created_by_user_id: { type: D.INTEGER, allowNull: false },
  },
  { tableName: "property_concerns", underscored: true, timestamps: true },
);
