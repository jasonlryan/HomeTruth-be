"use strict";
module.exports = {
  async up(q, S) {
    const tables = await q.showAllTables();
    if (!tables.includes("demo_property_claims"))
      await q.createTable("demo_property_claims", {
        id: {
          type: S.UUID,
          primaryKey: true,
          allowNull: false,
        },
        applicant_id: {
          type: S.INTEGER,
          allowNull: false,
          references: {
            model: "users",
            key: "id",
          },
          onDelete: "CASCADE",
        },
        property_id: {
          type: S.INTEGER,
          allowNull: false,
          references: {
            model: "properties",
            key: "id",
          },
          onDelete: "CASCADE",
        },
        address_selection_id: {
          type: S.STRING(128),
          allowNull: false,
        },
        relationship_type: {
          type: S.STRING(32),
          allowNull: false,
        },
        status: {
          type: S.STRING(32),
          allowNull: false,
          defaultValue: "pending",
        },
        evidence: {
          type: S.JSON,
          allowNull: true,
        },
        evidence_expires_at: {
          type: S.DATE,
          allowNull: true,
        },
        reviewer_id: {
          type: S.INTEGER,
          allowNull: true,
          references: {
            model: "users",
            key: "id",
          },
        },
        review_reason: {
          type: S.STRING(500),
          allowNull: true,
        },
        review_history: {
          type: S.JSON,
          allowNull: true,
        },
        reviewed_at: {
          type: S.DATE,
          allowNull: true,
        },
        grant_status: {
          type: S.STRING(32),
          allowNull: true,
        },
        granted_at: {
          type: S.DATE,
          allowNull: true,
        },
        created_at: {
          type: S.DATE,
          allowNull: false,
        },
        updated_at: {
          type: S.DATE,
          allowNull: false,
        },
      });
    const indexes = await q.showIndex("demo_property_claims");
    if (!indexes.some((i) => i.name === "demo_claim_applicant_dwelling_role"))
      await q.addIndex(
        "demo_property_claims",
        ["applicant_id", "property_id", "relationship_type"],
        {
          unique: true,
          name: "demo_claim_applicant_dwelling_role",
        },
      );
    if (!indexes.some((i) => i.name === "demo_claim_property_status"))
      await q.addIndex("demo_property_claims", ["property_id", "status"], {
        name: "demo_claim_property_status",
      });
  },
  async down(q) {
    await q.dropTable("demo_property_claims");
  },
};
