'use strict';

// Wagers are immutable once recorded (no pending/failed state machine like deposits/withdrawals —
// a wager either succeeds atomically inside wagerService or is rejected before any row is written).
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('wagers', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.literal('gen_random_uuid()'),
      },
      member_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'members', key: 'id' },
      },
      wallet_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'wallets', key: 'id' },
      },
      amount: { type: Sequelize.DECIMAL(36, 18), allowNull: false },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
    });

    await queryInterface.addIndex('wagers', ['wallet_id']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('wagers');
  },
};
