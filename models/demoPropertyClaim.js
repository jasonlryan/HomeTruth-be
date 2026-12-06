"use strict";
const { DataTypes: D } = require("sequelize");
const db = require("../config/database");
module.exports = db.define(
  "DemoPropertyClaim",
  {
    id: {
      type: D.UUID,
      primaryKey: true,
      defaultValue: D.UUIDV4,
    },
    applicant_id: {
      type: D.INTEGER,
      allowNull: false,
    },
    property_id: {
      type: D.INTEGER,
      allowNull: false,
    },
    address_selection_id: {
      type: D.STRING(128),
      allowNull: false,
    },
    relationship_type: {
      type: D.STRING(32),
      allowNull: false,
    },
    status: {
      type: D.STRING(32),
      allowNull: false,
      defaultValue: "pending",
    },
    evidence: D.JSON,
    evidence_expires_at: D.DATE,
    reviewer_id: D.INTEGER,
    review_reason: D.STRING(500),
    review_history: D.JSON,
    reviewed_at: D.DATE,
    grant_status: D.STRING(32),
    granted_at: D.DATE,
  },
  {
    tableName: "demo_property_claims",
    underscored: true,
    timestamps: true,
  },
);
