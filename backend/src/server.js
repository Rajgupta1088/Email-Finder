import { app, servesFrontend } from './app.js';
import { disconnectAuth, initializeAuth } from './services/auth.js';
import { config } from './config.js';
import { logger } from './utils/logger.js';
import { drainEmailVerification } from './services/emailVerification.js';
import { recoverSearchJobs, startSearchQueue, stopSearchQueue } from './services/jobService.js';
import { startRenderWorker } from './services/renderWorker.js';
import { connectDatabase, databaseType, disconnectDatabase, getStore } from './services/store.js';
import { stopKeepAlive } from './keepalive/routes.js';
import { seedRenderTarget } from './keepalive/configuration.js';

if (config.onRender && (!config.mongoUri || !servesFrontend)) {
  logger.error('Render requires MONGODB_URI and a production build in frontend/dist.');
  process.exit(1);
}

let startupStage = 'database connection';
try {
  await connectDatabase();
  startupStage = 'authentication initialization';
  await initializeAuth();
  if (config.onRender) {
    startupStage = 'keep-alive initialization';
    await seedRenderTarget(getStore().keepAlive, process.env.RENDER_EXTERNAL_URL);
  }
  logger.info({ databaseType }, 'Database connected');
  if (!config.onRender) {
    await recoverSearchJobs().catch(err => logger.warn({ err }, 'Could not recover unfinished searches'));
  }
} catch (error) {
  if (config.onRender) {
    logger.error({ stage: startupStage, name: error.name, code: error.code }, 'Render startup failed. Check MongoDB access and initial admin configuration.');
    await disconnectDatabase();
    process.exit(1);
  }
  logger.warn({ err: error, databaseType }, 'Database unavailable');
}

let releaseWorker;
let shuttingDown = false;
const workerError = error => {
  if (shuttingDown) return;
  logger.error({ name: error.name, code: error.code }, 'Render search worker stopped. Restarting to recover unfinished jobs.');
  void shutdown('search worker failure', 1);
};
const server = app.listen(config.port, '0.0.0.0', () => {
  logger.info({ host: '0.0.0.0', port: config.port }, 'API listening');
  if (config.onRender && !shuttingDown) {
    releaseWorker = startRenderWorker({
      start() {
        if (shuttingDown) return;
        startSearchQueue();
        void recoverSearchJobs().catch(workerError);
      },
      onError: workerError
    });
  }
});

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopKeepAlive();
  logger.info({ signal }, 'Shutting down');
  const deadline = setTimeout(() => {
    logger.warn('Shutdown deadline reached. Unfinished searches will recover from saved progress.');
    process.exit(1);
  }, 25_000).unref();
  try {
    await Promise.all([new Promise(resolve => server.close(resolve)), stopSearchQueue()]);
    try {
      await drainEmailVerification();
      await releaseWorker?.();
    } finally {
      disconnectAuth();
      await disconnectDatabase();
    }
  } catch (error) {
    logger.error({ name: error.name, code: error.code }, 'Shutdown cleanup failed');
    exitCode = 1;
  } finally {
    clearTimeout(deadline);
    process.exit(exitCode);
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void shutdown(signal); });
