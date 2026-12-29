const { User, SavedNote, ChatHistory, BudgetCalculation } = require('../models');

const limit = 5;

class SavedItemError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.body = { success: false, message, ...details };
  }
}

async function usage(user_id, transaction) {
  const notes = await SavedNote.count({ where: { user_id }, transaction });
  const budgets = await BudgetCalculation.count({ where: { user_id, is_saved: true }, transaction });
  return { notes, budgets, used: notes + budgets, limit };
}

// Acquire the same existing row for both item types before the first snapshot read.
function withOwner(userId, write) {
  return User.sequelize.transaction(async transaction => {
    const owner = await User.findByPk(userId, {
      attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE,
    });
    if (!owner) throw new SavedItemError(401, 'Unauthorized');
    return write(transaction);
  });
}

function requireSpace({ used }) {
  if (used >= limit) {
    throw new SavedItemError(400, 'Saved item limit reached.', {
      code: 'SAVED_ITEM_LIMIT', used, limit,
    });
  }
}

function saveNote(user_id, chat_history_id, title) {
  return withOwner(user_id, async transaction => {
    const chat = await ChatHistory.findOne({ where: { id: chat_history_id, user_id }, transaction });
    if (!chat) throw new SavedItemError(404, 'Chat history record not found or does not belong to this user');
    const existing = await SavedNote.findOne({ where: { user_id, chat_history_id }, transaction });
    if (existing) throw new SavedItemError(409, 'This chat message is already saved as a note');
    const before = await usage(user_id, transaction);
    requireSpace(before);
    const savedNote = await SavedNote.create({
      user_id, chat_history_id,
      title: title || `Note from ${new Date().toLocaleDateString()}`,
      user_message: chat.userMessage,
      assistant_reply: chat.assistantReply,
    }, { transaction });
    return { savedNote, savedNotesCount: before.notes + 1, totalSavedItems: before.used + 1 };
  });
}

function saveBudget(user_id, id, name) {
  return withOwner(user_id, async transaction => {
    const budget = await BudgetCalculation.findOne({ where: { user_id, id }, transaction });
    if (!budget) throw new SavedItemError(404, 'Budget calculation not found');
    const before = await usage(user_id, transaction);
    const added = !budget.is_saved;
    if (added) requireSpace(before);
    budget.is_saved = true;
    if (name !== undefined) budget.name = name;
    await budget.save({ transaction });
    return { id: budget.id, is_saved: budget.is_saved, name: budget.name, totalSavedItems: before.used + Number(added) };
  });
}

module.exports = { usage, saveNote, saveBudget, SavedItemError };
