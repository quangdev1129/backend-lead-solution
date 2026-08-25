import { Router } from 'express';
import { z } from 'zod';
import * as wagerService from '../services/wagerService';
import { parseUuidParam, positiveDecimalAmountSchema } from '../lib/validation';

export const walletsRouter = Router();

const placeWagerBody = z.object({
  amount: positiveDecimalAmountSchema,
});

walletsRouter.post('/:walletId/wagers', async (req, res, next) => {
  try {
    const walletId = parseUuidParam(req.params.walletId, 'walletId');
    const body = placeWagerBody.parse(req.body);
    const wager = await wagerService.placeWager({ walletId, amount: body.amount, requestId: res.locals.requestId });

    res.status(201).json({
      id: wager.id,
      walletId: wager.walletId,
      amount: wager.amount,
    });
  } catch (err) {
    next(err);
  }
});
