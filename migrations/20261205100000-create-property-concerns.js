"use strict";
module.exports = {
  async up(q, S) {
    // MySQL commits DDL independently. Guard each named step so a failed
    // migration can resume without dropping already-persisted review data.
    const tables = new Set(
      (await q.showAllTables()).map((t) => (typeof t === "string" ? t : t.tableName)),
    );
    const create = async (name, fields) => {
      if (!tables.has(name)) {
        await q.createTable(name, fields);
        tables.add(name);
      }
    };
    const index = async (table, fields, options) => {
      if (!(await q.showIndex(table)).some((item) => item.name === options.name))
        await q.addIndex(table, fields, options);
    };
    const constraint = async (table, options) => {
      const keys = await q.getForeignKeyReferencesForTable(table);
      if (!keys.some((key) => key.constraintName === options.name))
        await q.addConstraint(table, options);
    };
    const uuid = () => ({ type: S.STRING(36), allowNull: false });
    const integer = () => ({ type: S.INTEGER, allowNull: false });
    const timestamps = () => ({
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false },
    });
    await create("property_concerns", {
      id: { ...uuid(), primaryKey: true },
      property_id: {
        ...integer(),
        references: { model: "properties", key: "id" },
        onDelete: "CASCADE",
      },
      title: { type: S.STRING(180), allowNull: false },
      archived_at: { type: S.DATE, allowNull: true },
      created_by_user_id: { ...integer(), references: { model: "users", key: "id" } },
      ...timestamps(),
    });
    await index("property_concerns", ["property_id", "id"], {
      unique: true,
      name: "concern_home_id",
    });
    await create("concern_associations", {
      id: { ...uuid(), primaryKey: true },
      property_id: integer(),
      concern_id: uuid(),
      revision: integer(),
      content: { type: S.JSON, allowNull: false },
      ...timestamps(),
    });
    await constraint("concern_associations", {
      fields: ["property_id", "concern_id"],
      type: "foreign key",
      name: "association_concern_home_fk",
      references: { table: "property_concerns", fields: ["property_id", "id"] },
      onDelete: "CASCADE",
    });
    await index("concern_associations", ["property_id", "concern_id", "id"], {
      unique: true,
      name: "association_home_concern_id",
    });
    await create("concern_association_revisions", {
      id: { ...uuid(), primaryKey: true },
      association_id: uuid(),
      property_id: integer(),
      concern_id: uuid(),
      revision: integer(),
      content: { type: S.JSON, allowNull: false },
      reviewed_by_user_id: { ...integer(), references: { model: "users", key: "id" } },
      idempotency_key: { type: S.STRING(191), allowNull: false },
      request_digest: { type: S.STRING(64), allowNull: false },
      ...timestamps(),
    });
    await constraint("concern_association_revisions", {
      fields: ["property_id", "concern_id", "association_id"],
      type: "foreign key",
      name: "revision_association_home_fk",
      references: { table: "concern_associations", fields: ["property_id", "concern_id", "id"] },
      onDelete: "CASCADE",
    });
    await index("concern_association_revisions", ["association_id", "revision"], {
      unique: true,
      name: "association_revision_unique",
    });
    await index(
      "concern_association_revisions",
      ["property_id", "reviewed_by_user_id", "idempotency_key"],
      { unique: true, name: "concern_review_receipt_unique" },
    );
  },
  async down(q) {
    await q.dropTable("concern_association_revisions");
    await q.dropTable("concern_associations");
    await q.dropTable("property_concerns");
  },
};
