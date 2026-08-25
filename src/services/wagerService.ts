import { sequelize } from '../db/sequelize';
import { Wallet, Wager, WalletTx } from '../db/models';
import { dec } from '../lib/money';
import { NotFoundError, UnprocessableError } from '../lib/errors';
import { logger } from '../lib/logger';

export interface PlaceWagerParams {
  walletId: string;
  amount: string;
  requestId?: string;
}

export async function placeWager(params: PlaceWagerParams): Promise<Wager> {
  const wager = await sequelize.transaction(async (t) => {
    // Lock the wallet row so concurrent wagers against the same wallet serialize instead of all
    // reading the same stale balance and all debiting against it (the overdraft race).
    const wallet = await Wallet.findOne({
      where: { id: params.walletId },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!wallet) {
      throw new NotFoundError(`Wallet ${params.walletId} not found`);
    }

    const amount = dec(params.amount);
    const balance = dec(wallet.balance);
    if (balance.isLessThan(amount)) {
      logger.warn('wager.rejected', {
        requestId: params.requestId,
        walletId: wallet.id,
        amount: params.amount,
        balance: wallet.balance,
        reason: 'insufficient_balance',
      });
      throw new UnprocessableError('insufficient balance');
    }

    const wager = await Wager.create(
      { memberId: wallet.memberId, walletId: wallet.id, amount: amount.toFixed(18) },
      { transaction: t },
    );

    await wallet.update(
      {
        balance: balance.minus(amount).toFixed(18),
        turnoverAccrued: dec(wallet.turnoverAccrued).plus(amount).toFixed(18),
      },
      { transaction: t },
    );

    await WalletTx.create(
      {
        walletId: wallet.id,
        type: 'wager',
        amount: amount.negated().toFixed(18),
        refType: 'wager',
        refId: wager.id,
      },
      { transaction: t },
    );

    return wager;
  });

  logger.info('wager.placed', {
    requestId: params.requestId,
    wagerId: wager.id,
    memberId: wager.memberId,
    walletId: wager.walletId,
    amount: wager.amount,
  });
  return wager;
}
