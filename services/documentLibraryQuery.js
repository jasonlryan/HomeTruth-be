const { Op, fn, col, where, cast } = require('sequelize');

function documentLibraryQuery({ page = '1', limit = '10', category, entryMethod, search = '' }) {
  const positive = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
  if (!positive(page) || !positive(limit) || typeof search !== 'string' ||
      [category, entryMethod].some(value => value !== undefined && typeof value !== 'string')) {
    return null;
  }
  const offset = (Number(page) - 1) * Number(limit);
  if (!Number.isSafeInteger(offset)) return null;

  const filters = {};
  if (category) filters.category = category;
  if (entryMethod) filters.entryMethod = entryMethod;
  const term = search.trim().toLowerCase();
  if (term) {
    // Match literal substrings. The displayed fallback ID uses the same session + id
    // input as the response formatter. No joins, so each source contributes once.
    const contains = value => where(fn('LOCATE', term, fn('LOWER', value)), { [Op.gt]: 0 });
    const hash = fn('SHA2', fn('CONCAT', fn('COALESCE', col('sessionId'), ''), col('id')), 256);
    // JSON_SEARCH matches tag values individually and takes a LIKE pattern.
    const pattern = '%' + term.replace(/[!%_]/g, '!$&') + '%';
    const tags = fn('LOWER', cast(col('tags'), 'CHAR'));
    filters[Op.or] = [
      ...['title', 'filename', 'originalName', 'documentId', 'category', 'source', 'url']
        .map(name => contains(col(name))),
      contains(cast(col('id'), 'CHAR')),
      // Only the fallback ID is displayed when no explicit document ID exists.
      { [Op.and]: [{ documentId: { [Op.or]: [null, ''] } }, contains(hash)] },
      where(fn('JSON_SEARCH', tags, 'one', pattern, '!'), { [Op.ne]: null }),
    ];
  }
  return {
    where: filters, limit: Number(limit), offset,
    order: [['processedAt', 'DESC'], ['id', 'DESC']],
  };
}

module.exports = documentLibraryQuery;
