"use strict";
const assert = require("node:assert/strict");
const Sequelize = require("sequelize");
const define = require("../models/maintenance");
const migration = require("../migrations/20261229090000-maintenance-and-works");
const schema = require("../schema/maintenance-v1");
async function verify(db) {
  const q = db.getQueryInterface();
  const models = define(db);
  const { tables } = schema(Sequelize);
  const [refs] = await db.query(
    "SELECT TABLE_NAME AS t, COLUMN_NAME AS c, REFERENCED_TABLE_NAME AS target, REFERENCED_COLUMN_NAME AS targetCol, CONSTRAINT_NAME AS fk FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY ORDINAL_POSITION",
  );
  for (const [name, model] of Object.entries(models)) {
    const cols = await q.describeTable(name);
    assert.deepEqual(Object.keys(cols), Object.keys(model.rawAttributes), name);
    for (const [key, attr] of Object.entries(model.rawAttributes)) {
      assert.equal(attr.field, key, name + "." + key);
      assert.equal(cols[key].allowNull, attr.allowNull, name + "." + key);
      assert.equal(
        cols[key].type.replaceAll(" ", "").toLowerCase(),
        attr.type
          .toSql()
          .replaceAll(" ", "")
          .toLowerCase()
          .replace("integer", "int"),
        name + "." + key,
      );
    }
    tables[name].refs.forEach(([local, target, remote], i) => {
      const actual = refs.filter(
        (r) => r.t === name && r.fk === "mw_" + name + "_fk_" + i,
      );
      assert.deepEqual(
        actual.map((x) => [x.c, x.target, x.targetCol]),
        local.map((c, j) => [c, target, remote[j]]),
        name,
      );
    });
  }
  console.log(
    "Model and SQL reference checks passed for " +
      Object.keys(models).length +
      " tables",
  );
}
async function main() {
  const e = process.env;
  if (
    e.DB_HOST !== "127.0.0.1" ||
    !/^kan62_(upgrade|clean)$/.test(e.DB_NAME) ||
    !["3462", "3463"].includes(e.DB_PORT)
  )
    throw Error("Requires disposable KAN-62 database");
  const db = new Sequelize(e.DB_NAME, e.DB_USER, e.DB_PASSWORD, {
    host: e.DB_HOST,
    port: +e.DB_PORT,
    dialect: "mysql",
    logging: false,
  });
  try {
    await verify(db);
    await migration.up(db.getQueryInterface(), Sequelize);
    await verify(db);
  } finally {
    await db.close();
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
module.exports = verify;
