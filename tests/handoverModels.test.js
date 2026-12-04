"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const Sequelize = require("sequelize");
function load(file, db) {
  const module = { exports: {} };
  vm.runInNewContext(
    `(function(require,module,exports){${fs.readFileSync(path.join(__dirname, "../models", file), "utf8")}\n})`,
    {},
  )(
    (name) => (name === "../config/database" ? db : require(name)),
    module,
    module.exports,
  );
  return module.exports;
}
test("every handover integer attribute owns its SQL column with no descriptor aliasing", () => {
  const db = new Sequelize.Sequelize("mysql://test:test@localhost/test", {
    logging: false,
  });
  const models = load("homeHandover.js", db);
  for (const model of Object.values(models))
    for (const [name, attribute] of Object.entries(model.rawAttributes)) {
      if (!["createdAt", "updatedAt"].includes(name))
        assert.equal(attribute.field, name, model.name + "." + name);
    }
});
test("relationship instance changes increment authority revision and bulk edits or resurrection fail", async () => {
  const db = new Sequelize.Sequelize("mysql://test:test@localhost/test", {
    logging: false,
  });
  const Model = load("propertyPerson.js", db);
  const row = Model.build(
    {
      id: 1,
      property_id: 10,
      user_id: 1,
      is_primary:false,verification_status:"unverified",source_type:"manual",
      relationship_type: "owner",
      relationship_status: "active",
      permission_level: "manage",
      access_revision: 1,
    },
    { isNewRecord: false, raw: true },
  );
  row.set("permission_level", "read");
  await row.validate();
  assert.equal(row.access_revision, 2);
  const ended = Model.build(
    {
      id: 1,
      property_id: 10,
      user_id: 1,
      is_primary:false,verification_status:"unverified",source_type:"manual",
      relationship_type: "owner",
      relationship_status: "ended",
      permission_level: "read",
      access_revision: 2,
    },
    { isNewRecord: false, raw: true },
  );
  ended.set("relationship_status", "active");
  await assert.rejects(ended.validate(), /new relationship/);
  await assert.rejects(
    Model.runHooks("beforeBulkUpdate", {
      attributes: { relationship_status: "active" },
    }),
    /locked instance/,
  );
});
