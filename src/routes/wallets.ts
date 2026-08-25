import { Router } from 'express';
import { z } from 'zod';
import * as wagerService from '../services/wagerService';
import { dec } from '../lib/money';
import { parseUuidParam } from '../lib/validation';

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
    const walletId = parseUuidParam(req.params.walletId, 'walletId');
    const body = placeWagerBody.parse(req.body);
    const wager = await wagerService.placeWager({ walletId, amount: body.amount });

    res.status(201).json({
      id: wager.id,
      walletId: wager.walletId,
      amount: wager.amount,
    });
  } catch (err) {
    next(err);
  }
});
