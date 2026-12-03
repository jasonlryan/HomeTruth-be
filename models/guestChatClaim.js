const {DataTypes} = require('sequelize');
const db = require('../config/database');
// Receipt proves origin; history remains user-scoped.
module.exports = db.define('guest_chat_claim', {
  session_id: {type: DataTypes.STRING, primaryKey: true},
  user_id: {type: DataTypes.INTEGER, allowNull: true},
  conversation_id: {type: DataTypes.STRING, allowNull: true, unique: true}
}, {tableName: 'guest_chat_claims'});
