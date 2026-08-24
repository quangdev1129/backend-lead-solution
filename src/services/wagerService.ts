import { sequelize } from '../db/sequelize';
import { Wallet, Wager, WalletTx } from '../db/models';
import { dec } from '../lib/money';
import { NotFoundError, UnprocessableError } from '../lib/errors';

export interface PlaceWagerParams {
  walletId: string;
  amount: string;
}

export async function placeWager(params: PlaceWagerParams): Promise<Wager> {
  return sequelize.transaction(async (t) => {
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
}
