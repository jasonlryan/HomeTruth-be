"use strict";
module.exports = {
  async up(q, S) {
    const columns = await q.describeTable("property_people");
    if (!columns.access_revision)
      await q.addColumn("property_people", "access_revision", {
        type: S.INTEGER,
        allowNull: false,
        defaultValue: 1,
      });
    const tables = new Set(
      (await q.showAllTables()).map((t) =>
        typeof t === "string" ? t : t.tableName,
      ),
    );
    const id = { type: S.INTEGER, primaryKey: true, autoIncrement: true };
    const n = { type: S.INTEGER, allowNull: false };
    const str = (size) => ({ type: S.STRING(size), allowNull: false });
    const nullable = { type: S.INTEGER, allowNull: true };
    const definitions = {
      property_record_audiences: {
        record_model: str(30),
        record_id: n,
        property_id: n,
        relationship_id: n,
        relationship_version: str(40),
      },
      handover_authorities: {
        property_id: n,
        user_id: n,
        relationship_id: n,
        relationship_version: str(40),
        purpose: str(40),
        scope: str(40),
        revoked: { type: S.BOOLEAN, allowNull: false, defaultValue: false },
      },
      handover_fields: {
        household_relationships: { type: S.JSON, allowNull: false },
        property_id: n,
        property_fact_id: n,
        author_user_id: n,
        relationship_id: n,
        statement_key: str(36),
        revision: n,
        kind: str(20),
        value_json: { type: S.JSON, allowNull: false },
        attribution_user_ids: { type: S.JSON, allowNull: false },
        evidence_source_id: nullable,
        source_revision: { type: S.STRING(64), allowNull: true },
        status: { ...str(20), defaultValue: "current" },
      },
      handover_approvals: {
        authority_kind: {
          type: S.STRING(30),
          allowNull: false,
          defaultValue: "statement",
        },
        source_revision: { type: S.STRING(64), allowNull: true },
        field_id: n,
        user_id: n,
        recipient_user_id: n,
        purpose: str(40),
        relationship_id: n,
        relationship_version: str(40),
      },
      home_handovers: {
        property_id: n,
        sender_user_id: n,
        sender_relationship_id: n,
        sender_relationship_version: str(40),
        recipient_user_id: n,
        purpose: str(40),
        status: { ...str(20), defaultValue: "pending" },
        expires_at: { type: S.DATE, allowNull: false },
        accepted_at: { type: S.DATE, allowNull: true },
        recipient_relationship_id: nullable,
        recipient_relationship_version: { type: S.STRING(40), allowNull: true },
      },
      handover_offer_fields: { offer_id: n, field_id: n },
      private_home_plans: {
        property_id: n,
        user_id: n,
        relationship_id: n,
        text: { type: S.TEXT, allowNull: false },
      },
      handover_operations: {
        user_id: n,
        property_id: n,
        operation: str(30),
        request_key: str(128),
        fingerprint: str(64),
        result_json: { type: S.JSON, allowNull: false },
      },
      handover_policy_state: {
        name: { type: S.STRING(40), primaryKey: true },
        cutover_at: { type: S.DATE(6), allowNull: false },
      },
      legacy_household_access: {
        relationship_id: { type: S.INTEGER, primaryKey: true },
        property_id: n,
        user_id: n,
        relationship_version: str(40),
        cutover_at: { type: S.DATE, allowNull: false },
      },
    };
    for (const [name, fields] of Object.entries(definitions))
      if (!tables.has(name))
        await q.createTable(name, {
          ...(name === "legacy_household_access" ? {} : { id }),
          ...Object.fromEntries(
            Object.entries(fields).map(([key, value]) => [key, { ...value }]),
          ),
          created_at: { type: S.DATE, allowNull: false },
          updated_at: { type: S.DATE, allowNull: false },
        });
    const approvalColumns = await q.describeTable("handover_approvals");
    if (!approvalColumns.authority_kind)
      await q.addColumn("handover_approvals", "authority_kind", {
        type: S.STRING(30),
        allowNull: false,
        defaultValue: "statement",
      });
    if (!approvalColumns.source_revision)
      await q.addColumn("handover_approvals", "source_revision", {
        type: S.STRING(64),
        allowNull: true,
      });
    const foreignKeys = [
      ["handover_fields", "property_id", "properties"],
      ["handover_fields", "property_fact_id", "property_facts"],
      ["handover_fields", "author_user_id", "users"],
      ["handover_approvals", "field_id", "handover_fields"],
      ["handover_approvals", "user_id", "users"],
      ["handover_approvals", "recipient_user_id", "users"],
      ["home_handovers", "property_id", "properties"],
      ["home_handovers", "sender_user_id", "users"],
      ["home_handovers", "recipient_user_id", "users"],
      ["handover_offer_fields", "offer_id", "home_handovers"],
      ["handover_offer_fields", "field_id", "handover_fields"],
      ["private_home_plans", "property_id", "properties"],
      ["private_home_plans", "user_id", "users"],
      ["handover_operations", "property_id", "properties"],
      ["handover_operations", "user_id", "users"],
      ["handover_authorities", "relationship_id", "property_people"],
      ["handover_authorities", "property_id", "properties"],
      ["handover_authorities", "user_id", "users"],
      ["legacy_household_access", "relationship_id", "property_people"],
      ["property_record_audiences", "relationship_id", "property_people"],
      ["property_record_audiences", "property_id", "properties"],
    ];
    for (const [table, column, target] of foreignKeys) {
      const name = `fk_${table}_${column}`;
      const [existing] = await q.sequelize.query(
        "SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=:table AND CONSTRAINT_NAME=:name",
        { replacements: { table, name } },
      );
      if (!existing.length)
        await q.addConstraint(table, {
          fields: [column],
          type: "foreign key",
          name,
          references: { table: target, field: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        });
    }
    // Commit the cutover and reader snapshot together. MySQL DDL above can retry;
    // a committed snapshot is never extended to relationships added afterwards.
    await q.sequelize.transaction(async (transaction) => {
      const [existing] = await q.sequelize.query(
        "SELECT name FROM handover_policy_state WHERE name='legacy-cutover' FOR UPDATE",
        { transaction },
      );
      if (existing.length) return;
      await q.sequelize.query(
        "INSERT INTO handover_policy_state (name,cutover_at,created_at,updated_at) VALUES ('legacy-cutover',NOW(6),NOW(),NOW())",
        { transaction },
      );
      await q.sequelize.query(
        `INSERT INTO legacy_household_access (relationship_id,property_id,user_id,relationship_version,cutover_at,created_at,updated_at)
    SELECT id,property_id,user_id,CAST(access_revision AS CHAR),NOW(6),NOW(),NOW() FROM property_people
    WHERE relationship_status='active' AND relationship_type IN ('owner','seller','tenant','landlord','manager')
    AND (start_date IS NULL OR start_date<=CURRENT_DATE) AND (end_date IS NULL OR end_date>CURRENT_DATE)`,
        { transaction },
      );
    });
    for (const [table, name, cols] of [
      [
        "handover_fields",
        "handover_field_lineage",
        ["statement_key", "kind", "revision"],
      ],
      ["handover_fields", "handover_field_fact_identity", ["property_fact_id"]],
      [
        "property_record_audiences",
        "property_record_reader_identity",
        ["record_model", "record_id", "relationship_id"],
      ],
      [
        "handover_operations",
        "handover_operation_identity",
        ["user_id", "property_id", "operation", "request_key"],
      ],
      [
        "handover_offer_fields",
        "handover_offer_field_identity",
        ["offer_id", "field_id"],
      ],
      [
        "handover_approvals",
        "handover_approval_identity",
        ["field_id", "user_id", "recipient_user_id", "purpose"],
      ],
    ]) {
      if (!(await q.showIndex(table)).some((i) => i.name === name))
        await q.addIndex(table, cols, { name, unique: true });
    }
    for (const [table, name, fields] of [
      [
        "home_handovers",
        "handover_recipient_status",
        ["property_id", "recipient_user_id", "status"],
      ],
      ["handover_fields", "handover_current_fields", ["property_id", "status"]],
      ["private_home_plans", "private_plan_owner", ["user_id", "property_id"]],
    ])
      if (!(await q.showIndex(table)).some((index) => index.name === name))
        await q.addIndex(table, fields, { name });
  },
  async down(q) {
    const [[row]] = await q.sequelize.query(
      "SELECT (SELECT COUNT(*) FROM handover_fields)+(SELECT COUNT(*) FROM private_home_plans)+(SELECT COUNT(*) FROM home_handovers) AS count",
    );
    if (Number(row.count))
      throw new Error(
        "Handover records exist; use a forward repair to preserve private records and receipts",
      );
    const [[protectedRows]] = await q.sequelize.query(
      "SELECT (SELECT COUNT(*) FROM legacy_household_access)+(SELECT COUNT(*) FROM property_record_audiences)+(SELECT COUNT(*) FROM handover_authorities)+(SELECT COUNT(*) FROM handover_operations) AS count",
    );
    if (Number(protectedRows.count))
      throw new Error(
        "Household privacy cutover exists; rollback requires a forward repair",
      );
    for (const t of [
      "handover_policy_state",
      "legacy_household_access",
      "handover_operations",
      "private_home_plans",
      "handover_offer_fields",
      "home_handovers",
      "handover_authorities",
      "handover_approvals",
      "handover_fields",
      "property_record_audiences",
    ])
      await q.dropTable(t);
    await q.removeColumn("property_people", "access_revision");
  },
};
