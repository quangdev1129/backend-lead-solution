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
  memberId: z.string().uuid(),
  amount: positiveDecimalString,
  // Spec: "turnoverMultiplier is an integer >= 0. Default 1."
  turnoverMultiplier: z.number().int().nonnegative().optional().default(1),
});

depositsRouter.post('/', async (req, res, next) => {
  try {
    const body = createDepositBody.parse(req.body);
    const deposit = await depositService.createDeposit({
      memberId: body.memberId,
      amount: body.amount,
      turnoverMultiplier: body.turnoverMultiplier,
    });

    res.status(201).json({
      id: deposit.id,
      pspRef: deposit.pspReference,
      status: deposit.status,
      memberId: deposit.memberId,
      walletId: deposit.walletId,
      amount: deposit.amount,
      turnoverMultiplier: deposit.turnoverMultiplier,
    });
  } catch (err) {
    next(err);
  }
});
