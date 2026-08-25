import { createApp } from './app';
import { config } from './config';
import { sequelize } from './db/sequelize';
import { logger } from './lib/logger';

async function main() {
  await sequelize.authenticate();
  const app = createApp();
  app.listen(config.port, () => {
    logger.info('service.started', { port: config.port, environment: config.env });
  });
}

main().catch((err) => {
  logger.error('service.start_failed', { error: err });
  process.exit(1);
});
