'use strict';
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('guest_chat_claims', {
      session_id: {type: Sequelize.STRING, primaryKey: true, allowNull: false},
      user_id: {type: Sequelize.INTEGER, allowNull: false, references: {model: 'users', key: 'id'}, onDelete: 'CASCADE'},
      conversation_id: {type: Sequelize.STRING, allowNull: false, unique: true},
      createdAt: {type: Sequelize.DATE, allowNull: false},
      updatedAt: {type: Sequelize.DATE, allowNull: false}
    });
  },
  async down(queryInterface) { await queryInterface.dropTable('guest_chat_claims'); }
};
