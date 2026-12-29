"use strict";
const schema = require("../schema/maintenance-v1");
const names = (fields) => fields.map((x) => "\u0060" + x + "\u0060").join(", ");
module.exports = {
  async up(q, S) {
    const { tables, parentKeys } = schema(S);
    const sql = (statement) => q.sequelize.query(statement);
    // MySQL commits each DDL operation. Reuse matching indexes, reject drift,
    // and create every child with its constraints in a single atomic statement.
    for (const [name, fields] of Object.entries(parentKeys)) {
      const indexes = await q.showIndex(name);
      const key = "mw_" + name;
      if (
        indexes.some(
          (i) =>
            i.unique &&
            i.fields.map((f) => f.attribute).join() === fields.join(),
        )
      )
        continue;
      if (indexes.some((i) => i.name === key))
        throw Error("Conflicting index " + key);
      await q.addIndex(name, fields, { unique: true, name: key });
    }
    for (const [name, { fields, refs, indexes, checks }] of Object.entries(
      tables,
    )) {
      const ddl = Object.entries(fields).map(
        ([k, f]) =>
          names([k]) +
          " " +
          q.sequelize.normalizeDataType(f.type).toSql() +
          (f.allowNull ? " NULL" : " NOT NULL") +
          (f.primaryKey ? " AUTO_INCREMENT PRIMARY KEY" : ""),
      );
      indexes.forEach(({ fields, unique }, i) =>
        ddl.push(
          (unique ? "UNIQUE " : "") +
            "KEY mw_idx_" +
            i +
            " (" +
            names(fields) +
            ")",
        ),
      );
      refs.forEach(([local, target, remote], i) =>
        ddl.push(
          "CONSTRAINT mw_" +
            name +
            "_fk_" +
            i +
            " FOREIGN KEY (" +
            names(local) +
            ") REFERENCES " +
            names([target]) +
            " (" +
            names(remote) +
            ") ON DELETE RESTRICT",
        ),
      );
      for (const [label, expr] of Object.entries(checks))
        ddl.push(
          "CONSTRAINT mw_" + name + "_" + label + " CHECK (" + expr + ")",
        );
      const body = " (" + ddl.join(", ") + ") ENGINE=InnoDB";
      const [existing] = await sql(
        "SELECT TABLE_NAME FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='" +
          name +
          "'",
      );
      if (!existing.length) await sql("CREATE TABLE " + names([name]) + body);
      else {
        // Compare server-normalised definitions including FK column order, nullability,
        // indexes and CHECK expressions. A partial retry must never adopt a lookalike.
        const [rows] = await sql("SHOW CREATE TABLE " + names([name]));
        const create = rows[0]["Create Table"];
        const expected = await q.describeTable(name);
        if (Object.keys(expected).join() !== Object.keys(fields).join())
          throw Error("Column drift: " + name);
        for (const [column, f] of Object.entries(fields)) {
          const type = q.sequelize
            .normalizeDataType(f.type)
            .toSql()
            .toLowerCase()
            .replace("integer", "int")
            .replaceAll(" ", "");
          const col = expected[column];
          if (
            col.type.toLowerCase().replaceAll(" ", "") !== type ||
            col.allowNull !== f.allowNull ||
            !!col.primaryKey !== !!f.primaryKey
          )
            throw Error("Column drift: " + name + "." + column);
        }
        for (const [index, { fields, unique }] of indexes.entries())
          if (
            !create.includes(
              (unique ? "UNIQUE " : "") +
                "KEY " +
                names(["mw_idx_" + index]) +
                " (" +
                fields.map((x) => names([x])).join(",") +
                ")",
            )
          )
            throw Error("Index drift: " + name);
        for (const [i, [local, target, remote]] of refs.entries()) {
          const fk =
            "CONSTRAINT " +
            names(["mw_" + name + "_fk_" + i]) +
            " FOREIGN KEY (" +
            names(local) +
            ") REFERENCES " +
            names([target]) +
            " (" +
            names(remote) +
            ")";
          if (!create.includes(fk)) throw Error("Foreign key drift: " + name);
        }
        for (const label of Object.keys(checks))
          if (
            !create.includes(
              "CONSTRAINT " + names(["mw_" + name + "_" + label]) + " CHECK",
            )
          )
            throw Error("Check drift: " + name);
      }
    }
  },
  async down() {
    throw Error(
      "Forward-only maintenance history. Recover from a verified backup or apply a reviewed corrective migration.",
    );
  },
};
