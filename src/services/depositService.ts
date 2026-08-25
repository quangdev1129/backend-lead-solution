import { randomUUID } from 'crypto';
import { sequelize } from '../db/sequelize';
import { Deposit } from '../db/models';
import { getWalletByMemberId } from './memberService';
import { NotFoundError } from '../lib/errors';
import { logger } from '../lib/logger';

export interface CreateDepositParams {
  memberId: string;
  amount: string;
  turnoverMultiplier: number;
  requestId?: string;
}

// No real PSP is wired up for this exercise. In a real integration this reference would come back
// from the PSP's "create payment" call; here we simulate it so A2 has something to look up by.
function simulatePspReference(): string {
  return `sim_${randomUUID()}`;
}

export async function createDeposit(params: CreateDepositParams): Promise<Deposit> {
  const wallet = await getWalletByMemberId(params.memberId);
  if (!wallet) {
    throw new NotFoundError(`No wallet for member ${params.memberId}`);
  }

  // Single-row insert — no other row is touched until the PSP callback confirms the deposit
  // (see pspCallbackService), so this doesn't strictly need a transaction, but wrapping it keeps
  // the "multi-step write = transaction" habit consistent as this function grows.
  const deposit = await sequelize.transaction(async (t) => {
    return Deposit.create(
      {
        memberId: params.memberId,
        walletId: wallet.id,
        amount: params.amount,
        turnoverMultiplier: params.turnoverMultiplier,
        pspReference: simulatePspReference(),
        status: 'pending',
      },
      { transaction: t },
    );
  });

  logger.info('deposit.created', {
    requestId: params.requestId,
    depositId: deposit.id,
    memberId: deposit.memberId,
    walletId: deposit.walletId,
    pspRef: deposit.pspReference,
    amount: deposit.amount,
    turnoverMultiplier: deposit.turnoverMultiplier,
    status: deposit.status,
  });
  return deposit;
}
