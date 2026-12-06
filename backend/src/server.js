import { app } from './app.js';
import { disconnectAuth, initializeAuth } from './services/auth.js';
import { config } from './config.js';
import { logger } from './utils/logger.js';
import { recoverSearchJobs } from './services/jobService.js';
import { connectDatabase, databaseType, disconnectDatabase } from './services/store.js';

try {
  await connectDatabase();
  await initializeAuth();
  logger.info({ databaseType }, 'Database connected');
  await recoverSearchJobs().catch(err => logger.warn({ err }, 'Could not recover unfinished searches'));
} catch (error) {
  logger.warn({ err: error, databaseType }, 'Database unavailable');
}

const server = app.listen(config.port, () => logger.info(`API listening on port ${config.port}`));

const shutdown = signal => {
  logger.info({ signal }, 'Shutting down');
  server.close(async () => {
    disconnectAuth();
    await disconnectDatabase();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
