import { DataTypes, Model, Sequelize } from 'sequelize';

export class Wager extends Model {
  declare id: string;
  declare memberId: string;
  declare walletId: string;
  declare amount: string;
}

export function initWager(sequelize: Sequelize): void {
  Wager.init(
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      memberId: { type: DataTypes.UUID, allowNull: false },
      walletId: { type: DataTypes.UUID, allowNull: false },
      amount: { type: DataTypes.DECIMAL(36, 18), allowNull: false },
    },
    { sequelize, tableName: 'wagers', underscored: true, updatedAt: false },
  );
}
