import { sequelize } from '../sequelize';
import { Member, initMember } from './member';
import { Wallet, initWallet } from './wallet';
import { Deposit, initDeposit } from './deposit';
import { WalletTx, initWalletTx } from './walletTx';
import { Wager, initWager } from './wager';

initMember(sequelize);
initWallet(sequelize);
initDeposit(sequelize);
initWalletTx(sequelize);
initWager(sequelize);

Member.hasOne(Wallet, { foreignKey: 'memberId', as: 'wallet' });
Wallet.belongsTo(Member, { foreignKey: 'memberId', as: 'member' });

Member.hasMany(Deposit, { foreignKey: 'memberId', as: 'deposits' });
Deposit.belongsTo(Member, { foreignKey: 'memberId', as: 'member' });
Wallet.hasMany(Deposit, { foreignKey: 'walletId', as: 'deposits' });
Deposit.belongsTo(Wallet, { foreignKey: 'walletId', as: 'wallet' });

Wallet.hasMany(WalletTx, { foreignKey: 'walletId', as: 'txs' });
WalletTx.belongsTo(Wallet, { foreignKey: 'walletId', as: 'wallet' });

Wallet.hasMany(Wager, { foreignKey: 'walletId', as: 'wagers' });
Wager.belongsTo(Wallet, { foreignKey: 'walletId', as: 'wallet' });

export { Member, Wallet, Deposit, WalletTx, Wager };
