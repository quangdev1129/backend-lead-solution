import { Router } from 'express';
import { z } from 'zod';
import * as pspCallbackService from '../services/pspCallbackService';
import { ConflictError } from '../lib/errors';
import { positiveDecimalAmountSchema } from '../lib/validation';

export const pspCallbacksRouter = Router();

const callbackBody = z.object({
  pspRef: z.string().min(1),
  status: z.enum(['completed', 'failed']),
  amount: positiveDecimalAmountSchema,
});

pspCallbacksRouter.post('/', async (req, res, next) => {
  try {
    const body = callbackBody.parse(req.body);
    const result = await pspCallbackService.handlePspCallback(
      body.pspRef,
      body.status,
      body.amount,
      res.locals.requestId,
    );

    if (result.outcome === 'not_found') {
      // Unknown reference: acknowledged, not an error we crash on — nothing to process.
      res.status(404).json({ error: 'unknown pspRef' });
      return;
    }

    if (result.outcome === 'amount_mismatch') {
      // Deposit is left 'pending' (not failed) so a corrected retry can still succeed later.
      throw new ConflictError('callback amount does not match the deposit amount', {
        expectedAmount: result.expectedAmount,
        callbackAmount: result.callbackAmount,
      });
    }

    if (result.outcome === 'invalid_transition') {
      throw new ConflictError('invalid deposit status transition', {
        currentStatus: result.currentStatus,
        requestedStatus: result.requestedStatus,
      });
    }

    // 'already_processed' and 'processed' return the same shape on purpose: the PSP doesn't need
    // to know (or be able to tell) whether this specific call did the work or a prior duplicate did.
    // Either way the correct answer is "we're done, stop retrying".
    res.status(200).json({
      id: result.deposit.id,
      pspRef: result.deposit.pspReference,
      status: result.deposit.status,
    });
  } catch (err) {
    next(err);
  }
});
