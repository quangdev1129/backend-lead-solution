import { Router } from 'express';
import { z } from 'zod';
import * as depositService from '../services/depositService';
import { dec } from '../lib/money';

export const depositsRouter = Router();

// A "positive decimal string" gate, reusing money.ts's dec() (which already rejects anything
// BigNumber can't parse as finite) instead of re-implementing decimal validation here.
const positiveDecimalString = z.string().refine((v) => {
  try {
    return dec(v).isGreaterThan(0);
  } catch {
    return false;
  }
}, 'must be a positive decimal string');

const createDepositBody = z.object({
  member_id: z.string().uuid(),
  amount: positiveDecimalString,
  turnover_multiplier: positiveDecimalString,
});

depositsRouter.post('/', async (req, res, next) => {
  try {
    const body = createDepositBody.parse(req.body);
    const deposit = await depositService.createDeposit({
      memberId: body.member_id,
      amount: body.amount,
      turnoverMultiplier: body.turnover_multiplier,
    });

    res.status(201).json({
      transaction_id: deposit.id,
      psp_reference: deposit.pspReference,
      status: deposit.status,
      member_id: deposit.memberId,
      wallet_id: deposit.walletId,
      amount: deposit.amount,
      turnover_multiplier: deposit.turnoverMultiplier,
    });
  } catch (err) {
    next(err);
  }
});
