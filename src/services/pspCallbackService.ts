import { sequelize } from '../db/sequelize';
import { Deposit, Wallet, WalletTx } from '../db/models';
import { dec } from '../lib/money';
import { logger } from '../lib/logger';

export type PspCallbackStatus = 'completed' | 'failed';

export type PspCallbackOutcome =
  | { outcome: 'not_found' }
  | { outcome: 'already_processed'; deposit: Deposit }
  | {
      outcome: 'invalid_transition';
      deposit: Deposit;
      currentStatus: 'completed' | 'failed';
      requestedStatus: PspCallbackStatus;
    }
  | { outcome: 'amount_mismatch'; deposit: Deposit; expectedAmount: string; callbackAmount: string }
  | { outcome: 'processed'; deposit: Deposit };

export async function handlePspCallback(
  pspReference: string,
  status: PspCallbackStatus,
  callbackAmount: string,
  requestId?: string,
): Promise<PspCallbackOutcome> {
  const result = await sequelize.transaction(async (t): Promise<PspCallbackOutcome> => {
    // Lock the deposit row first. A second, concurrent call for the same psp_reference blocks here
    // until this transaction commits or rolls back — that's what makes the whole handler idempotent
    // under concurrent duplicate delivery, not just sequential duplicate delivery.
    const deposit = await Deposit.findOne({
      where: { pspReference },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!deposit) {
      return { outcome: 'not_found' };
    }

    // The PSP-reported amount is part of every callback contract. Check it even on retries so an
    // inconsistent delivery is never acknowledged as a valid duplicate.
    // If it disagrees with what we quoted at deposit creation, don't credit an amount we can't
    // verify against a fixed, known-good number: reject
    // this callback attempt without transitioning the deposit's state (it stays 'pending', so a
    // corrected retry or manual reconciliation can still land later) — see DECISIONS.md.
    if (!dec(callbackAmount).isEqualTo(dec(deposit.amount))) {
      return {
        outcome: 'amount_mismatch',
        deposit,
        expectedAmount: deposit.amount,
        callbackAmount,
      };
    }

    // Only an exact repeat of the terminal status is an idempotent duplicate. An opposite terminal
    // status is an invalid state-machine transition and must be rejected explicitly.
    if (deposit.status === status) {
      return { outcome: 'already_processed', deposit };
    }
    if (deposit.status !== 'pending') {
      return {
        outcome: 'invalid_transition',
        deposit,
        currentStatus: deposit.status,
        requestedStatus: status,
      };
    }

    if (status === 'failed') {
      await deposit.update({ status: 'failed' }, { transaction: t });
      return { outcome: 'processed', deposit };
    }

    // Credit the wallet and accrue the turnover requirement.
    // Lock order is always deposit -> wallet (see DECISIONS.md) so two transactions can never deadlock
    // by locking the same two rows in opposite order.
    const wallet = await Wallet.findOne({
      where: { id: deposit.walletId },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!wallet) {
      throw new Error(`Wallet ${deposit.walletId} not found for deposit ${deposit.id}`);
    }

    const amount = dec(deposit.amount);
    const newBalance = dec(wallet.balance).plus(amount);
    const newTurnoverRequired = dec(wallet.turnoverRequired).plus(amount.times(deposit.turnoverMultiplier));

    await wallet.update(
      {
        balance: newBalance.toFixed(18),
        turnoverRequired: newTurnoverRequired.toFixed(18),
      },
      { transaction: t },
    );

    // Second line of defense: if two transactions somehow both got here for the same deposit (e.g.
    // a future code change drops the lock above), this insert collides on the partial unique index
    // and throws instead of silently double-crediting.
    await WalletTx.create(
      {
        walletId: wallet.id,
        type: 'deposit',
        amount: amount.toFixed(18),
        refType: 'deposit',
        refId: deposit.id,
      },
      { transaction: t },
    );

    await deposit.update({ status: 'completed' }, { transaction: t });
    return { outcome: 'processed', deposit };
  });

  logger.info('psp.callback_handled', {
    requestId,
    pspRef: pspReference,
    requestedStatus: status,
    callbackAmount,
    outcome: result.outcome,
    ...(result.outcome !== 'not_found' && {
      depositId: result.deposit.id,
      depositStatus: result.deposit.status,
    }),
  });
  return result;
}
