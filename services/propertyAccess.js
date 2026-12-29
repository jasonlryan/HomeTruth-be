const hasCurrentReadPermission = require("./propertyReadPermission");

module.exports = function propertyAccess(PropertyPerson, DomainError, deniedMessage) {
  return async ({ userId, propertyId, allowedLevels, transaction, lock }) => {
    const relationship = await PropertyPerson.findOne({
      where: { property_id: propertyId, user_id: userId, relationship_status: "active" },
      transaction,
      lock,
    });
    if (!hasCurrentReadPermission(relationship)) {
      throw new DomainError("Property record not found", 404);
    }
    if (allowedLevels && !allowedLevels.has(relationship.permission_level)) {
      throw new DomainError(deniedMessage, 403);
    }
    return relationship;
  };
};
