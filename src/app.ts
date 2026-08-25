import express, { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { healthRouter } from './routes/health';
import { membersRouter } from './routes/members';
import { depositsRouter } from './routes/deposits';
import { pspCallbacksRouter } from './routes/pspCallbacks';
import { walletsRouter } from './routes/wallets';
import { withdrawalsRouter } from './routes/withdrawals';
import { HttpError } from './lib/errors';
import { logger } from './lib/logger';
import { requestLogging } from './lib/requestLogging';

const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {
    logger.warn('http.validation_failed', {
      requestId: res.locals.requestId,
      method: req.method,
      path: req.path,
      issueCount: err.issues.length,
    });
    res.status(400).json({ error: 'validation_error', details: err.issues });
    return;
  }
  if (err instanceof HttpError) {
    logger.warn('http.domain_error', {
      requestId: res.locals.requestId,
      method: req.method,
      path: req.path,
      status: err.status,
      errorName: err.name,
      message: err.message,
    });
    res.status(err.status).json({ error: err.name, message: err.message, ...(err.details && { details: err.details }) });
    return;
  }
  logger.error('http.unhandled_error', {
    requestId: res.locals.requestId,
    method: req.method,
    path: req.path,
    error: err,
  });
  res.status(500).json({ error: 'internal_error' });
};

export function createApp() {
  const app = express();
  app.use(requestLogging);
  app.use(express.json());

  app.use('/health', healthRouter);
  app.use('/members', membersRouter);
  app.use('/deposits', depositsRouter);
  app.use('/psp/callbacks', pspCallbacksRouter);
  app.use('/wallets', walletsRouter);
  app.use('/withdrawals', withdrawalsRouter);
  // Mount your new routes here.

  app.use(errorHandler);
  return app;
}
