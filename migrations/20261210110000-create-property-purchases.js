"use strict";
// Additive acquisition records; existing property, fact and document rows unchanged.
module.exports = {
  async up(q, S) {
    const fk = (table, nullable = false) => ({
      type: S.INTEGER,
      allowNull: nullable,
      references: { model: table, key: "id" },
      onDelete: nullable ? "SET NULL" : "CASCADE",
      onUpdate: "CASCADE",
    });
    await q.createTable(
      "property_purchases",
      {
        id: { type: S.INTEGER, primaryKey: true, autoIncrement: true },
        property_id: fk("properties"),
        reported_by_user_id: fk("users"),
        idempotency_key: { type: S.STRING(36), allowNull: false },
        request_hash: { type: S.STRING(64), allowNull: false },
        label: { type: S.STRING(180), allowNull: false },
        reported_buyer_name: { type: S.STRING(180), allowNull: true },
        reported_purchased_on: { type: S.DATEONLY, allowNull: true },
        title_number: { type: S.STRING(80), allowNull: true },
        property_document_id: fk("property_documents", true),
        evidence_source_id: fk("evidence_sources", true),
        version: { type: S.INTEGER, allowNull: false, defaultValue: 1 },
        created_at: {
          type: S.DATE,
          allowNull: false,
          defaultValue: S.literal("CURRENT_TIMESTAMP"),
        },
        updated_at: {
          type: S.DATE,
          allowNull: false,
          defaultValue: S.literal("CURRENT_TIMESTAMP"),
        },
      },
      {
        uniqueKeys: {
          property_purchase_request_unique: {
            fields: ["property_id", "reported_by_user_id", "idempotency_key"],
          },
        },
      },
    );
  },
  async down(q) {
    const [[row]] = await q.sequelize.query(
      "SELECT COUNT(*) AS count FROM property_purchases",
    );
    if (Number(row.count) > 0)
      throw new Error(
        "Purchase history exists; restore or migrate it deliberately before rollback.",
      );
    await q.dropTable("property_purchases");
  },
};
