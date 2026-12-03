'use strict';
module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable('chat_histories');
    if (!columns.property_id) await queryInterface.addColumn('chat_histories', 'property_id', {type: Sequelize.INTEGER, allowNull: true});
    if (!columns.evidence_scope) await queryInterface.addColumn('chat_histories', 'evidence_scope', {type: Sequelize.JSON, allowNull: true});
  },
  async down(queryInterface) {
    const columns = await queryInterface.describeTable('chat_histories');
    if (columns.property_id) await queryInterface.removeColumn('chat_histories', 'property_id');
    if (columns.evidence_scope) await queryInterface.removeColumn('chat_histories', 'evidence_scope');
  },
};
