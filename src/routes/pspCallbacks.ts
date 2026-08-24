import { Router } from 'express';
import { z } from 'zod';
import * as pspCallbackService from '../services/pspCallbackService';

export const pspCallbacksRouter = Router();

const callbackBody = z.object({
  psp_reference: z.string().min(1),
  status: z.enum(['completed', 'failed']),
});

pspCallbacksRouter.post('/', async (req, res, next) => {
  try {
    const body = callbackBody.parse(req.body);
    const result = await pspCallbackService.handlePspCallback(body.psp_reference, body.status);

    if (result.outcome === 'not_found') {
      // Unknown reference: acknowledged, not an error we crash on — nothing to process.
      res.status(404).json({ error: 'unknown psp_reference' });
      return;
    }

    // 'already_processed' and 'processed' return the same shape on purpose: the PSP doesn't need
    // to know (or be able to tell) whether this specific call did the work or a prior duplicate did.
    // Either way the correct answer is "we're done, stop retrying".
    res.status(200).json({
      transaction_id: result.deposit.id,
      psp_reference: result.deposit.pspReference,
      status: result.deposit.status,
    });
  } catch (err) {
    next(err);
  }
});
