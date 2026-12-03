const {Transaction} = require('sequelize');
// A nullable receipt reserves a session. Only a non-null owner proves a claim.
// All guest appends and claims take this row lock in the same database transaction.
module.exports = async function withGuestSession({db, Claim}, sessionId, operation) {
  const perform = () => db.transaction({isolationLevel:Transaction.ISOLATION_LEVELS.READ_COMMITTED}, async transaction => {
    let receipt = await Claim.findByPk(sessionId, {transaction, lock:transaction.LOCK.UPDATE});
    if (!receipt) receipt = await Claim.create({session_id:sessionId,user_id:null,conversation_id:null}, {transaction});
    return operation(receipt, transaction);
  });
  try { return await perform(); }
  catch (error) {
    if (error.name !== 'SequelizeUniqueConstraintError') throw error;
    return perform();
  }
};
