"use strict";
const db = require("../config/database");
const { PropertyPerson } = require("../models");
const current = require("./propertyReadPermission");
// The supported lifecycle write path. Never reactivate an ended row: a newly
// established relationship gets a new identity and no inherited disclosures.
async function transition(actorId, propertyId, relationshipId, changes) {
  return db.transaction(async (transaction) => {
    const actor = await PropertyPerson.findOne({
      where: {
        user_id: actorId,
        property_id: propertyId,
        relationship_status: "active",
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (
      !current(actor) ||
      !["manage", "admin"].includes(actor.permission_level)
    )
      throw Object.assign(
        new Error("Current relationship management authority required"),
        { statusCode: 403 },
      );
    const row = await PropertyPerson.findOne({
      where: { id: relationshipId, property_id: propertyId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row)
      throw Object.assign(new Error("Relationship not found"), {
        statusCode: 404,
      });
    const allowed = [
      "relationship_status",
      "relationship_type",
      "permission_level",
      "start_date",
      "end_date",
    ];
    if (Object.keys(changes).some((key) => !allowed.includes(key)))
      throw new Error("Unsupported relationship change");
    await row.update(changes, { transaction });
    return row;
  });
}
module.exports = { transition };
