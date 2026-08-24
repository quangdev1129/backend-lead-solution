'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('deposits', {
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
      turnover_multiplier: { type: Sequelize.DECIMAL(36, 18), allowNull: false },
      // Simulated PSP reference (no real PSP in this exercise). Unique so a callback can look up
      // exactly one deposit, and so we can't accidentally create two deposits for the same reference.
      psp_reference: { type: Sequelize.STRING, allowNull: false, unique: true },
      status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'pending' },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
    });

    // Defense in depth: even if application code drifts, the DB itself won't accept a bad status.
    // (Raw SQL here — Sequelize's addConstraint shorthand for CHECK + an IN-list doesn't translate
    // cleanly across dialects, so this is more predictable than fighting the query builder for it.)
    await queryInterface.sequelize.query(
      `ALTER TABLE deposits ADD CONSTRAINT deposits_status_check CHECK (status IN ('pending', 'completed', 'failed'))`,
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable('deposits');
  },
};
