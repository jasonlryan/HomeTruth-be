'use strict';
module.exports = {
 async up(queryInterface, Sequelize) {
   const columns=await queryInterface.describeTable('chat_histories');
   if(!columns.action) await queryInterface.addColumn('chat_histories','action',{type:Sequelize.JSON,allowNull:true});
 },
 async down(queryInterface) {
   const columns=await queryInterface.describeTable('chat_histories');
   if(columns.action) await queryInterface.removeColumn('chat_histories','action');
 }
};
