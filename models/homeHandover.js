"use strict";
const { DataTypes: D } = require("sequelize");
const db = require("../config/database");
const define = (name, fields) =>
  db.define(
    name,
    {
      id: { type: D.INTEGER, primaryKey: true, autoIncrement: true },
      ...Object.fromEntries(
        Object.entries(fields).map(([name, definition]) => [
          name,
          { ...definition, field: name },
        ]),
      ),
    },
    { tableName: name, underscored: true, timestamps: true },
  );
const integer = { type: D.INTEGER, allowNull: false };
const text = { type: D.TEXT, allowNull: false };
const Field = define("handover_fields", {
  property_id: integer,
  property_fact_id: integer,
  author_user_id: integer,
  relationship_id: integer,
  household_relationships: { type: D.JSON, allowNull: false },
  statement_key: { type: D.STRING(36), allowNull: false },
  revision: integer,
  kind: { type: D.STRING(20), allowNull: false },
  value_json: { type: D.JSON, allowNull: false },
  attribution_user_ids: { type: D.JSON, allowNull: false },
  evidence_source_id: { type: D.INTEGER, allowNull: true },
  source_revision: { type: D.STRING(64), allowNull: true },
  status: { type: D.STRING(20), allowNull: false, defaultValue: "current" },
});
const Authority = define("handover_authorities", {
  property_id: integer,
  user_id: integer,
  relationship_id: integer,
  relationship_version: { type: D.STRING(40), allowNull: false },
  purpose: { type: D.STRING(40), allowNull: false },
  scope: { type: D.STRING(40), allowNull: false },
  revoked: { type: D.BOOLEAN, allowNull: false, defaultValue: false },
});
const Approval = define("handover_approvals", {
  authority_kind: {
    type: D.STRING(30),
    allowNull: false,
    defaultValue: "statement",
  },
  source_revision: { type: D.STRING(64), allowNull: true },
  field_id: integer,
  user_id: integer,
  recipient_user_id: integer,
  purpose: { type: D.STRING(40), allowNull: false },
  relationship_id: integer,
  relationship_version: { type: D.STRING(40), allowNull: false },
});
const Offer = define("home_handovers", {
  property_id: integer,
  sender_user_id: integer,
  sender_relationship_id: integer,
  sender_relationship_version: { type: D.STRING(40), allowNull: false },
  recipient_user_id: integer,
  purpose: { type: D.STRING(40), allowNull: false },
  status: { type: D.STRING(20), allowNull: false, defaultValue: "pending" },
  expires_at: { type: D.DATE, allowNull: false },
  accepted_at: { type: D.DATE, allowNull: true },
  recipient_relationship_id: { type: D.INTEGER, allowNull: true },
  recipient_relationship_version: { type: D.STRING(40), allowNull: true },
});
const OfferField = define("handover_offer_fields", {
  offer_id: integer,
  field_id: integer,
});
const Plan = define("private_home_plans", {
  property_id: integer,
  user_id: integer,
  relationship_id: integer,
  text,
});
const Operation = define("handover_operations", {
  user_id: integer,
  property_id: integer,
  operation: { type: D.STRING(30), allowNull: false },
  request_key: { type: D.STRING(128), allowNull: false },
  fingerprint: { type: D.STRING(64), allowNull: false },
  result_json: { type: D.JSON, allowNull: false },
});
const LegacyAccess = db.define(
  "legacy_household_access",
  {
    relationship_id: { type: D.INTEGER, primaryKey: true },
    property_id: { ...integer, field: "property_id" },
    user_id: { ...integer, field: "user_id" },
    relationship_version: { type: D.STRING(40), allowNull: false },
    cutover_at: { type: D.DATE, allowNull: false },
  },
  { tableName: "legacy_household_access", underscored: true, timestamps: true },
);
const Audience = define("property_record_audiences", {
  record_model: { type: D.STRING(30), allowNull: false },
  record_id: integer,
  property_id: integer,
  relationship_id: integer,
  relationship_version: { type: D.STRING(40), allowNull: false },
});
module.exports = {
  Audience,
  LegacyAccess,
  Field,
  Authority,
  Approval,
  Offer,
  OfferField,
  Plan,
  Operation,
};
