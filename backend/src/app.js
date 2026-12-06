import express from 'express';
import cors from 'cors';
import pinoHttp from 'pino-http';
import searchRoutes from './routes/searchRoutes.js';
import placesRoutes from './routes/placesRoutes.js';
import emailRoutes from './routes/emailRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import healthRoutes from './routes/healthRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import { config } from './config.js';
import { logger } from './utils/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export const app = express();

app.disable('x-powered-by');
app.use(cors({ origin: config.clientOrigin.split(',').map(origin => origin.trim()) }));
app.use(express.json({ limit: '32kb' }));
app.use(pinoHttp({ logger }));
app.use('/api/search', searchRoutes);
app.use('/api/places', placesRoutes);
app.use('/api/emails', emailRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/settings', settingsRoutes);
app.use(notFoundHandler);
app.use(errorHandler);
