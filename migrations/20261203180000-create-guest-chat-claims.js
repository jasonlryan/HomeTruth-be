'use strict';
module.exports = {
  async up(queryInterface, Sequelize) {
    const guestColumns = await queryInterface.describeTable('guest_chat_sessions');
    if (!guestColumns.action) await queryInterface.addColumn('guest_chat_sessions', 'action', {type: Sequelize.JSON, allowNull: true});
    await queryInterface.createTable('guest_chat_claims', {
      session_id: {type: Sequelize.STRING, primaryKey: true, allowNull: false},
      user_id: {type: Sequelize.INTEGER, allowNull: true, references: {model: 'users', key: 'id'}, onDelete: 'CASCADE'},
      conversation_id: {type: Sequelize.STRING, allowNull: true, unique: true},
      createdAt: {type: Sequelize.DATE, allowNull: false},
      updatedAt: {type: Sequelize.DATE, allowNull: false}
    });
  },
  async down(queryInterface) {
    await queryInterface.dropTable('guest_chat_claims');
    await queryInterface.removeColumn('guest_chat_sessions', 'action');
  }
};
