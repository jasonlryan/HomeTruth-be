"use strict";

// Defaults protect raw/rolling older INSERTs without requiring trigger privileges.
// FK SET NULL leaves these non-content classification columns untouched.
module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable("property_facts");
    if (!columns.source_access) {
      await queryInterface.addColumn("property_facts", "source_access", {
        type: Sequelize.ENUM("unknown", "property_shared", "source_required"),
        allowNull: false,
        defaultValue: "unknown",
      });
    }
    const sources = await queryInterface.describeTable("evidence_sources");
    if (!sources.source_access) {
      await queryInterface.addColumn("evidence_sources", "source_access", {
        type: Sequelize.ENUM("unknown", "property_reference", "private_document"),
        allowNull: false,
        defaultValue: "unknown",
      });
    }
    // Missing FKs do not prove shared origin: manual sources can have lost both.
    await queryInterface.sequelize.query(`UPDATE evidence_sources SET source_access='private_document'
      WHERE property_document_id IS NOT NULL OR user_document_id IS NOT NULL
         OR source_type IN ('user_document','ai_extraction')`);
    await queryInterface.sequelize.query(`UPDATE property_facts SET source_access='source_required'
      WHERE evidence_source_id IS NOT NULL OR created_from IN ('ocr','ai')`);
  },

  async down(queryInterface) {
    const columns = await queryInterface.describeTable("property_facts");
    const sources = await queryInterface.describeTable("evidence_sources");
    // Stop all writers for rollback; never remove either marker if protected or
    // ambiguous records remain. Forward repair is the populated-data default.
    if (columns.source_access) {
      const [[{count}]] = await queryInterface.sequelize.query(`SELECT COUNT(*) AS count FROM property_facts
        WHERE source_access <> 'property_shared' OR evidence_source_id IS NOT NULL
           OR created_from NOT IN ('manual','system')`);
      if (Number(count) > 0) throw new Error("Cannot remove protected or unknown fact classifications; use a forward fix.");
    }
    if (sources.source_access) {
      const [[{count}]] = await queryInterface.sequelize.query(`SELECT COUNT(*) AS count FROM evidence_sources
        WHERE source_access <> 'property_reference' OR property_document_id IS NOT NULL
           OR user_document_id IS NOT NULL OR source_type IN ('user_document','ai_extraction')`);
      if (Number(count) > 0) throw new Error("Cannot remove protected or unknown evidence classifications; use a forward fix.");
    }
    if (columns.source_access) await queryInterface.removeColumn("property_facts", "source_access");
    if (sources.source_access) await queryInterface.removeColumn("evidence_sources", "source_access");
  },
};
