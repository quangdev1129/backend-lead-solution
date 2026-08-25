import { randomUUID } from 'crypto';
import { RequestHandler } from 'express';
import { logger } from './logger';

const requestIdPattern = /^[A-Za-z0-9._:-]{1,128}$/;

export const requestLogging: RequestHandler = (req, res, next) => {
  const suppliedRequestId = req.get('x-request-id');
  const requestId = suppliedRequestId && requestIdPattern.test(suppliedRequestId) ? suppliedRequestId : randomUUID();
  const startedAt = process.hrtime.bigint();

  res.locals.requestId = requestId;
  res.setHeader('x-request-id', requestId);
  res.once('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    logger.info('http.request_completed', {
      requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Number(durationMs.toFixed(3)),
    });
  });

  next();
};
