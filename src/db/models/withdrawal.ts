import { DataTypes, Model, Sequelize } from 'sequelize';

export type WithdrawalStatus = 'pending' | 'completed' | 'failed';

export class Withdrawal extends Model {
  declare id: string;
  declare memberId: string;
  declare walletId: string;
  declare amount: string;
  declare status: WithdrawalStatus;
}

export function initWithdrawal(sequelize: Sequelize): void {
  Withdrawal.init(
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      memberId: { type: DataTypes.UUID, allowNull: false },
      walletId: { type: DataTypes.UUID, allowNull: false },
      amount: { type: DataTypes.DECIMAL(36, 18), allowNull: false },
      status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'pending' },
    },
    { sequelize, tableName: 'withdrawals', underscored: true },
  );
}
