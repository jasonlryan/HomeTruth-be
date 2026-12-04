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
  const audiences = new Map();
  async function membership() {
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
  async function prepare(records, recordModel = "PropertyFact") {
    const state = await membership();
    if (!state) return;
    const keys = records.filter(
      (record) => !audiences.has(`${recordModel}:${record.id}`),
    );
    if (!keys.length) return;
    const rows = await models.Audience.findAll({
      where: {
        record_model: recordModel,
        record_id: keys.map((record) => record.id),
        property_id: propertyId,
        relationship_id: state.relationship.id,
        relationship_version: String(state.relationship.access_revision),
      },
      transaction: options.transaction,
    });
    keys.forEach((record) =>
      audiences.set(`${recordModel}:${record.id}`, false),
    );
    rows.forEach((row) =>
      audiences.set(`${recordModel}:${row.record_id}`, true),
    );
  }
  async function shared(record, recordModel = "PropertyFact") {
    const state = await membership();
    if (!state) return false;
    if (
      record.created_by_user_id === userId ||
      record.extracted_by_user_id === userId
    )
      return true;
    await prepare([record], recordModel);
    if (audiences.get(`${recordModel}:${record.id}`)) return true;
    const { relationship, snapshot } = state;
    return Boolean(
      snapshot &&
      String(relationship.access_revision) === snapshot.relationship_version &&
      record.createdAt &&
      new Date(record.createdAt) <= new Date(snapshot.cutover_at),
    );
  }
  return { shared, prepare };
};
