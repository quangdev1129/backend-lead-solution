import { DataTypes, Model, Sequelize } from 'sequelize';

export type DepositStatus = 'pending' | 'completed' | 'failed';

export class Deposit extends Model {
  declare id: string;
  declare memberId: string;
  declare walletId: string;
  // DECIMAL comes back from the pg driver as a string. Keep it that way (see src/lib/money.ts).
  declare amount: string;
  // turnoverMultiplier is an INTEGER column (not money), so it round-trips as a plain JS number.
  declare turnoverMultiplier: number;
  declare pspReference: string;
  declare status: DepositStatus;
}

export function initDeposit(sequelize: Sequelize): void {
  Deposit.init(
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      memberId: { type: DataTypes.UUID, allowNull: false },
      walletId: { type: DataTypes.UUID, allowNull: false },
      amount: { type: DataTypes.DECIMAL(36, 18), allowNull: false },
      turnoverMultiplier: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      pspReference: { type: DataTypes.STRING, allowNull: false, unique: true },
      status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'pending' },
    },
    { sequelize, tableName: 'deposits', underscored: true },
  );
}
