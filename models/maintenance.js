"use strict";
// Explicit registration for service callers. Never sync this model set over
// migrated tables: multi-column constraints and checks live in MySQL.
module.exports = function maintenanceModels(db) {
  const { tables } = require("../schema/maintenance-v1")(
    require("sequelize").DataTypes,
  );
  return Object.fromEntries(
    Object.entries(tables).map(([name, { fields }]) => [
      name,
      db.models[name] ||
        db.define(
          name,
          // Sequelize annotates each attribute with its column name and model.
          // The frozen DDL deliberately shares field descriptors across columns.
          Object.fromEntries(
            Object.entries(fields).map(([key, value]) => [key, { ...value }]),
          ),
          { tableName: name, timestamps: false },
        ),
    ]),
  );
};
