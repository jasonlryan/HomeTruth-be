const hasCurrentReadPermission = require("./propertyReadPermission");

const canContribute = level => ["contribute", "manage", "admin"].includes(level);

function propertyAccess(PropertyPerson, DomainError, deniedMessage) {
  return async ({ userId, propertyId, permission, transaction, lock }) => {
    const relationship = await PropertyPerson.findOne({
      where: { property_id: propertyId, user_id: userId, relationship_status: "active" },
      transaction,
      lock,
    });
    if (!hasCurrentReadPermission(relationship)) {
      throw new DomainError("Property record not found", 404);
    }
    const level = relationship.permission_level;
    const allowed = permission === "read" ||
      (permission === "contribute" && canContribute(level)) ||
      (permission === "manage" && ["manage", "admin"].includes(level));
    if (!allowed) {
      throw new DomainError(deniedMessage, 403);
    }
    return relationship;
  };
}

module.exports = { propertyAccess, canContribute };
