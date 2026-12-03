const {randomUUID} = require('node:crypto');
const {Transaction} = require('sequelize');
const {offerForStoredReply} = require('./askManualHandoff');
const failure = (statusCode, message) => Object.assign(new Error(message), {statusCode});

module.exports = async function claimGuestChat({db, ChatHistory, GuestChatSession, Claim}, {userId, sessionId}) {
  if (!Number.isSafeInteger(userId) || userId <= 0 || typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 255) {
    throw failure(400, 'A valid guest_session_id and authenticated user are required');
  }
  // READ COMMITTED avoids competing absent-key gap locks. The unique receipt key
  // serialises claims, including claims by different users and different processes.
  const perform = () => db.transaction({isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED}, async transaction => {
    const receipt = await Claim.findByPk(sessionId, {transaction, lock: transaction.LOCK.UPDATE});
    if (receipt) {
      if (receipt.user_id !== userId) throw failure(409, 'Guest session is unavailable');
      const messageCount = await ChatHistory.count({where: {user_id: userId, conversation_id: receipt.conversation_id}, transaction});
      if (!messageCount) throw failure(404, 'Claimed conversation no longer exists');
      return {conversation_id: receipt.conversation_id, messageCount};
    }
    const conversationId = `guest_${randomUUID()}`;
    // A competing insert waits for this entire transaction, then re-reads its
    // committed receipt. A partial transcript can never become visible.
    await Claim.create({session_id: sessionId, user_id: userId, conversation_id: conversationId}, {transaction});
    const rows = await GuestChatSession.findAll({where: {session_id: sessionId}, order: [['createdAt', 'ASC'], ['id', 'ASC']], transaction, lock: transaction.LOCK.UPDATE});
    if (!rows.length) throw failure(404, 'Guest session not found');
    // Historical IDs are ambiguous without a receipt. Never call an ordinary or
    // partially copied transcript a successful guest-origin claim.
    if (await ChatHistory.findOne({where: {conversation_id: sessionId}, transaction})) {
      throw failure(409, 'Guest session conflicts with an existing conversation');
    }
    for (const row of rows) {
      // Guest context is untrusted. Derive a navigation-only offer from the
      // server's recognised handoff reply; never import home/item identifiers.
      const action = offerForStoredReply({userMessage: row.user_message, assistantReply: row.assistant_reply}).actions?.[0];
      await ChatHistory.create({user_id: userId, conversation_id: conversationId,
        userMessage: row.user_message, assistantReply: row.assistant_reply,
        is_saved: false, action: action || null, createdAt: row.createdAt}, {transaction});
    }
    await GuestChatSession.destroy({where: {id: rows.map(row => row.id)}, transaction});
    return {conversation_id: conversationId, messageCount: rows.length};
  });
  try { return await perform(); }
  catch (error) {
    if (error.name !== 'SequelizeUniqueConstraintError') throw error;
    return perform();
  }
};
