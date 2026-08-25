import { sequelize } from '../db/sequelize';
import { Wallet, Withdrawal, WalletTx } from '../db/models';
import { dec } from '../lib/money';
import { NotFoundError, UnprocessableError } from '../lib/errors';
import { logger } from '../lib/logger';

export interface CreateWithdrawalParams {
  memberId: string;
  amount: string;
  requestId?: string;
}

export async function createWithdrawal(params: CreateWithdrawalParams): Promise<Withdrawal> {
  const withdrawal = await sequelize.transaction(async (t) => {
    // Lock the wallet row. This is what stops two concurrent withdrawal requests from both reading
    // "turnover ok, balance ok" and both debiting — the second one blocks here until the first
    // commits, then re-checks against the now-updated balance.
    const wallet = await Wallet.findOne({
      where: { memberId: params.memberId },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!wallet) {
      throw new NotFoundError(`No wallet for member ${params.memberId}`);
    }

    const turnoverRequired = dec(wallet.turnoverRequired);
    const turnoverAccrued = dec(wallet.turnoverAccrued);
    if (turnoverAccrued.isLessThan(turnoverRequired)) {
      // Spec: "return 422 with a body that tells the client how much turnover is still outstanding."
      const details = {
        turnoverRequired: turnoverRequired.toFixed(18),
        turnoverAccrued: turnoverAccrued.toFixed(18),
        turnoverOutstanding: turnoverRequired.minus(turnoverAccrued).toFixed(18),
      };
      logger.warn('withdrawal.rejected', {
        requestId: params.requestId,
        memberId: params.memberId,
        walletId: wallet.id,
        amount: params.amount,
        reason: 'turnover_requirement_not_met',
        ...details,
      });
      throw new UnprocessableError('turnover requirement not met', details);
    }

    const amount = dec(params.amount);
    const balance = dec(wallet.balance);
    if (balance.isLessThan(amount)) {
      logger.warn('withdrawal.rejected', {
        requestId: params.requestId,
        memberId: params.memberId,
        walletId: wallet.id,
        amount: params.amount,
        balance: wallet.balance,
        reason: 'insufficient_balance',
      });
      throw new UnprocessableError('insufficient balance');
    }

    // Debit now, at creation time — there is no withdrawal-confirmation callback in this exercise's
    // scope, so "Pending" describes the external payout, not whether the wallet has been charged.
    // See DECISIONS.md.
    const withdrawal = await Withdrawal.create(
      { memberId: params.memberId, walletId: wallet.id, amount: amount.toFixed(18), status: 'pending' },
      { transaction: t },
    );

    await wallet.update({ balance: balance.minus(amount).toFixed(18) }, { transaction: t });

    await WalletTx.create(
      {
        walletId: wallet.id,
        type: 'withdrawal',
        amount: amount.negated().toFixed(18),
        refType: 'withdrawal',
        refId: withdrawal.id,
      },
      { transaction: t },
    );

    return withdrawal;
  });

  logger.info('withdrawal.created', {
    requestId: params.requestId,
    withdrawalId: withdrawal.id,
    memberId: withdrawal.memberId,
    walletId: withdrawal.walletId,
    amount: withdrawal.amount,
    status: withdrawal.status,
  });
  return withdrawal;
}
