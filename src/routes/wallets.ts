import { Router } from 'express';
import { z } from 'zod';
import * as wagerService from '../services/wagerService';
import { dec } from '../lib/money';

export const walletsRouter = Router();

const positiveDecimalString = z.string().refine((v) => {
  try {
    return dec(v).isGreaterThan(0);
  } catch {
    return false;
  }
}, 'must be a positive decimal string');

const placeWagerBody = z.object({
  amount: positiveDecimalString,
});

walletsRouter.post('/:walletId/wagers', async (req, res, next) => {
  try {
    const body = placeWagerBody.parse(req.body);
    const wager = await wagerService.placeWager({ walletId: req.params.walletId, amount: body.amount });

    res.status(201).json({
      id: wager.id,
      wallet_id: wager.walletId,
      amount: wager.amount,
    });
  } catch (err) {
    next(err);
  }
});
