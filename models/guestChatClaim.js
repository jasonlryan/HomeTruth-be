const {DataTypes} = require('sequelize');
const db = require('../config/database');
// Receipt proves origin; history remains user-scoped.
module.exports = db.define('guest_chat_claim', {
  session_id: {type: DataTypes.STRING, primaryKey: true},
  user_id: {type: DataTypes.INTEGER, allowNull: false},
  conversation_id: {type: DataTypes.STRING, allowNull: false, unique: true}
}, {tableName: 'guest_chat_claims'});
