// A status flag alone does not establish a current home relationship.
module.exports = function hasCurrentReadPermission(relationship, now = new Date()) {
  if (!relationship || relationship.relationship_status !== 'active' ||
      !['read', 'contribute', 'manage', 'admin'].includes(relationship.permission_level)) return false;
  const today = now.toISOString().slice(0, 10);
  const dateOnly = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  // end_date is the first inactive day.
  return (!relationship.start_date || dateOnly(relationship.start_date) <= today) &&
    (!relationship.end_date || dateOnly(relationship.end_date) > today);
};
