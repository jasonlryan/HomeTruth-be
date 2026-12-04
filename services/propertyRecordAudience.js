"use strict";
const current = require("./propertyReadPermission");
// Every ORM property fact/task writer captures the actual contemporaneous readers
// in the same transaction. Dates, primary flags and later joins confer no access.
async function capture(record, recordModel, options = {}) {
  if (record.fact_namespace === "handover") return;
  const { PropertyPerson } = require("../models");
  const { Audience } = require("../models/homeHandover");
  const relationships = await PropertyPerson.findAll({
    where: { property_id: record.property_id, relationship_status: "active" },
    transaction: options.transaction,
  });
  const readers = relationships.filter(
    (r) =>
      current(r) &&
      ["owner", "seller", "tenant", "landlord", "manager"].includes(
        r.relationship_type,
      ),
  );
  if (readers.length)
    await Audience.bulkCreate(
      readers.map((r) => ({
        record_model: recordModel,
        record_id: record.id,
        property_id: record.property_id,
        relationship_id: r.id,
        relationship_version: String(r.access_revision),
      })),
      { transaction: options.transaction },
    );
}
module.exports = { capture };
