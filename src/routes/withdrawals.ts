import { Router } from 'express';
import { z } from 'zod';
import * as withdrawalService from '../services/withdrawalService';
import { positiveDecimalAmountSchema } from '../lib/validation';

export const withdrawalsRouter = Router();

const createWithdrawalBody = z.object({
  memberId: z.string().uuid(),
  amount: positiveDecimalAmountSchema,
});

withdrawalsRouter.post('/', async (req, res, next) => {
  try {
    const body = createWithdrawalBody.parse(req.body);
    const withdrawal = await withdrawalService.createWithdrawal({
      memberId: body.memberId,
      amount: body.amount,
      requestId: res.locals.requestId,
    });

    res.status(201).json({
      id: withdrawal.id,
      memberId: withdrawal.memberId,
      walletId: withdrawal.walletId,
      amount: withdrawal.amount,
      status: withdrawal.status,
    });
  } catch (err) {
    next(err);
  }
});
