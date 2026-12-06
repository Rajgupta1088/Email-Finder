import { app } from './app.js';
import { config } from './config.js';
import { logger } from './utils/logger.js';
import { connectDatabase, databaseType, disconnectDatabase } from './services/store.js';

try {
  await connectDatabase();
  logger.info({ databaseType }, 'Database connected');
} catch (error) {
  logger.warn({ err: error, databaseType }, 'Database unavailable');
}

const server = app.listen(config.port, () => logger.info(`API listening on port ${config.port}`));

const shutdown = signal => {
  logger.info({ signal }, 'Shutting down');
  server.close(async () => {
    await disconnectDatabase();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
