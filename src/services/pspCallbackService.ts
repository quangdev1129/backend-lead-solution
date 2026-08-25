import { sequelize } from '../db/sequelize';
import { Deposit, Wallet, WalletTx } from '../db/models';
import { dec } from '../lib/money';

export type PspCallbackStatus = 'completed' | 'failed';

export type PspCallbackOutcome =
  | { outcome: 'not_found' }
  | { outcome: 'already_processed'; deposit: Deposit }
  | { outcome: 'amount_mismatch'; deposit: Deposit; expectedAmount: string; callbackAmount: string }
  | { outcome: 'processed'; deposit: Deposit };

export async function handlePspCallback(
  pspReference: string,
  status: PspCallbackStatus,
  // Spec: "The amount in the callback may differ from the deposit amount. Decide what to do and
  // document it." Optional because not every caller may echo it back, but checked whenever present.
  callbackAmount?: string,
): Promise<PspCallbackOutcome> {
  return sequelize.transaction(async (t) => {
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

    // Already handled by an earlier call (sequential duplicate, or we were the one waiting on the
    // lock above while a concurrent duplicate went first) — no-op, report current state.
    if (deposit.status !== 'pending') {
      return { outcome: 'already_processed', deposit };
    }

    if (status === 'failed') {
      await deposit.update({ status: 'failed' }, { transaction: t });
      return { outcome: 'processed', deposit };
    }

    // status === 'completed'. If the PSP's reported amount disagrees with what we quoted at deposit
    // creation, don't credit an amount we can't verify against a fixed, known-good number: reject
    // this callback attempt without transitioning the deposit's state (it stays 'pending', so a
    // corrected retry or manual reconciliation can still land later) — see DECISIONS.md.
    if (callbackAmount !== undefined && !dec(callbackAmount).isEqualTo(dec(deposit.amount))) {
      return {
        outcome: 'amount_mismatch',
        deposit,
        expectedAmount: deposit.amount,
        callbackAmount,
      };
    }

    // Credit the wallet and accrue the turnover requirement.
    // Lock order is always deposit -> wallet (see plan.md §6) so two transactions can never deadlock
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
}
