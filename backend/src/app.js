import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import pinoHttp from 'pino-http';
import searchRoutes from './routes/searchRoutes.js';
import placesRoutes from './routes/placesRoutes.js';
import emailRoutes from './routes/emailRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import healthRoutes from './routes/healthRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import { createKeepAliveRoutes, keepAliveReport } from './keepalive/routes.js';
import { config } from './config.js';
import { logger } from './utils/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { authRoutes, protectWrites, requireAdmin, requireUser } from './services/auth.js';

export const app = express();

app.disable('x-powered-by');
app.use(cors({ origin: config.clientOrigin.split(',').map(origin => origin.trim()), credentials: true }));
app.use(express.json({ limit: '32kb' }));
app.use(pinoHttp({ logger, serializers: { req: req => ({ method: req.method, url: req.url }), res: res => ({ statusCode: res.statusCode }) } }));
app.get('/health', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ status: 'ok', service: 'email-finder', timestamp: new Date().toISOString() });
});
app.use('/api/health', healthRoutes);
app.post('/api/keepalive/report', ...keepAliveReport);
app.use('/api', protectWrites);
app.use('/api/auth', authRoutes);
app.use('/api', requireUser);
app.use('/api/search', searchRoutes);
app.use('/api/places', requireAdmin, placesRoutes);
app.use('/api/emails', emailRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/keepalive', createKeepAliveRoutes());

const webBuild = fileURLToPath(new URL('../../frontend/dist', import.meta.url));
const webIndex = join(webBuild, 'index.html');
export const servesFrontend = config.nodeEnv === 'production' && existsSync(webIndex);
if (servesFrontend) {
  app.use('/api', notFoundHandler);
  app.use('/assets', express.static(join(webBuild, 'assets'), { immutable: true, maxAge: '1y', index: false, redirect: false }));
  app.use(express.static(webBuild, { index: false, redirect: false }));
  app.get('*', (req, res, next) => {
    if (extname(req.path) || !req.accepts('html')) return next();
    res.sendFile(webIndex, { headers: { 'Cache-Control': 'no-cache' } });
  });
}

app.use(notFoundHandler);
app.use(errorHandler);
