import { Router } from 'express';
import { z } from 'zod';
import * as withdrawalService from '../services/withdrawalService';
import { dec } from '../lib/money';

export const withdrawalsRouter = Router();

const positiveDecimalString = z.string().refine((v) => {
  try {
    return dec(v).isGreaterThan(0);
  } catch {
    return false;
  }
}, 'must be a positive decimal string');

const createWithdrawalBody = z.object({
  memberId: z.string().uuid(),
  amount: positiveDecimalString,
});

withdrawalsRouter.post('/', async (req, res, next) => {
  try {
    const body = createWithdrawalBody.parse(req.body);
    const withdrawal = await withdrawalService.createWithdrawal({
      memberId: body.memberId,
      amount: body.amount,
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
