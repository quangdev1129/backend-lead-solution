'use strict';

// Cumulative turnover gate (see plan.md §7 / DECISIONS.md): both columns only ever increase.
// turnover_required rises on each completed deposit (amount * multiplier); turnover_accrued rises
// on each wager. A withdrawal is allowed once turnover_accrued >= turnover_required.
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('wallets', 'turnover_required', {
      type: Sequelize.DECIMAL(36, 18),
      allowNull: false,
      defaultValue: '0',
    });
    await queryInterface.addColumn('wallets', 'turnover_accrued', {
      type: Sequelize.DECIMAL(36, 18),
      allowNull: false,
      defaultValue: '0',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('wallets', 'turnover_required');
    await queryInterface.removeColumn('wallets', 'turnover_accrued');
  },
};
