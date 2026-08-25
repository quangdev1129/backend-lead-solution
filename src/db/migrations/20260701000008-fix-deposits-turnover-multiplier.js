'use strict';

// Spec correction (caught on a careful re-read of the exercise's literal example payloads, not
// caught the first time through): turnoverMultiplier is "an integer >= 0, default 1", not a
// decimal string. This was originally modeled as DECIMAL(36,18) NOT NULL with no default — fixed
// here rather than by hand-editing the original migration, since that one already ran.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE deposits
        ALTER COLUMN turnover_multiplier TYPE INTEGER USING turnover_multiplier::integer,
        ALTER COLUMN turnover_multiplier SET DEFAULT 1
    `);
    await queryInterface.sequelize.query(
      `ALTER TABLE deposits ADD CONSTRAINT deposits_turnover_multiplier_check CHECK (turnover_multiplier >= 0)`,
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `ALTER TABLE deposits DROP CONSTRAINT deposits_turnover_multiplier_check`,
    );
    await queryInterface.sequelize.query(`
      ALTER TABLE deposits
        ALTER COLUMN turnover_multiplier TYPE DECIMAL(36, 18) USING turnover_multiplier::decimal,
        ALTER COLUMN turnover_multiplier DROP DEFAULT
    `);
  },
};
