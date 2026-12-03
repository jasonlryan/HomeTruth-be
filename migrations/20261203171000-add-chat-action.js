'use strict';
module.exports = {
 async up(queryInterface, Sequelize) { await queryInterface.addColumn('chat_histories','action',{type:Sequelize.JSON,allowNull:true}); },
 async down(queryInterface) { await queryInterface.removeColumn('chat_histories','action'); }
};
