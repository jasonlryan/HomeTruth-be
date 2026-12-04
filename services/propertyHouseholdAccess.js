"use strict";
const current = require("./propertyReadPermission");
// Build once per request, from authoritative membership and bounded cutover rows.
module.exports = function householdAccess(
  models,
  userId,
  propertyId,
  options = {},
) {
  let prepared;
  async function prepare() {
    if (!prepared)
      prepared = (async () => {
        const relationship = await models.PropertyPerson.findOne({
          where: {
            user_id: userId,
            property_id: propertyId,
            relationship_status: "active",
          },
          transaction: options.transaction,
        });
        if (!current(relationship)) return null;
        const snapshot = await models.LegacyAccess.findOne({
          where: {
            relationship_id: relationship.id,
            property_id: propertyId,
            user_id: userId,
          },
          transaction: options.transaction,
        });
        return { relationship, snapshot };
      })();
    return prepared;
  }
  async function shared(record, recordModel = "PropertyFact") {
    const state = await prepare();
    if (!state) return false;
    if (record.created_by_user_id === userId) return true;
    const { relationship, snapshot } = state;
    const audience = await models.Audience.findOne({
      where: {
        record_model: recordModel,
        record_id: record.id,
        property_id: propertyId,
        relationship_id: relationship.id,
        relationship_version: String(relationship.access_revision),
      },
      transaction: options.transaction,
    });
    if (audience) return true;
    return Boolean(
      snapshot &&
      String(relationship.access_revision) === snapshot.relationship_version &&
      record.createdAt &&
      new Date(record.createdAt) <= new Date(snapshot.cutover_at),
    );
  }
  return { shared };
};
