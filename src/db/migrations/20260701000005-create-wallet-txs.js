'use strict';

// Append-only ledger. Every balance-affecting write (deposit credit, wager debit, withdrawal debit)
// inserts exactly one row here in the same transaction as the balance update, so SUM(amount) per
// wallet always reconciles to wallets.balance. amount is signed (credits positive, debits negative).
//
// The partial unique index on (ref_type, ref_id) is the idempotency backstop: application code
// already guards against double-processing via row locks (see pspCallbackService), but if that
// logic ever has a gap, a second insert for the same (ref_type, ref_id) is rejected by the DB
// itself instead of silently double-crediting/debiting.
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('wallet_txs', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.literal('gen_random_uuid()'),
      },
      wallet_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'wallets', key: 'id' },
      },
      type: { type: Sequelize.STRING, allowNull: false },
      amount: { type: Sequelize.DECIMAL(36, 18), allowNull: false },
      ref_type: { type: Sequelize.STRING, allowNull: true },
      ref_id: { type: Sequelize.UUID, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
    });

    await queryInterface.sequelize.query(
      `ALTER TABLE wallet_txs ADD CONSTRAINT wallet_txs_type_check CHECK (type IN ('deposit', 'wager', 'withdrawal'))`,
    );

    await queryInterface.sequelize.query(
      `CREATE UNIQUE INDEX wallet_txs_ref_unique ON wallet_txs (ref_type, ref_id) WHERE ref_type IS NOT NULL`,
    );

    await queryInterface.addIndex('wallet_txs', ['wallet_id']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('wallet_txs');
  },
};
