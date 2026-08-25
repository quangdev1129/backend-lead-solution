import { Router } from 'express';
import { z } from 'zod';
import * as depositService from '../services/depositService';
import { positiveDecimalAmountSchema, turnoverMultiplierSchema } from '../lib/validation';

export const depositsRouter = Router();

const createDepositBody = z.object({
  memberId: z.string().uuid(),
  amount: positiveDecimalAmountSchema,
  // Spec: "turnoverMultiplier is an integer >= 0. Default 1."
  turnoverMultiplier: turnoverMultiplierSchema.optional().default(1),
});

depositsRouter.post('/', async (req, res, next) => {
  try {
    const body = createDepositBody.parse(req.body);
    const deposit = await depositService.createDeposit({
      memberId: body.memberId,
      amount: body.amount,
      turnoverMultiplier: body.turnoverMultiplier,
      requestId: res.locals.requestId,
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
