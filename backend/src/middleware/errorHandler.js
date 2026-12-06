import { ZodError } from 'zod';
import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

export function notFoundHandler(_req, res) {
  res.status(404).json({ success: false, error: { message: 'Route not found' } });
}

export function errorHandler(error, _req, res, _next) {
  if (error instanceof ZodError) {
    return res.status(400).json({
      success: false,
      error: { message: 'Validation failed', details: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) }
    });
  }
  if (!error.expose) logger.error({ err: error }, 'Request failed');
  const mongoUnavailable = mongoose.connection.readyState !== 1 &&
    (error instanceof mongoose.Error ||
      ['MongoServerSelectionError', 'MongoNetworkError', 'MongoTimeoutError'].includes(error.name));
  if (mongoUnavailable) {
    return res.status(503).json({
      success: false,
      error: { message: 'MongoDB is unavailable; database-backed features cannot be used until the database connection is restored.' }
    });
  }
  const status = Number.isInteger(error.status) ? error.status : 500;
  return res.status(status).json({
    success: false,
    error: { message: status >= 500 && !error.expose ? 'Internal server error' : error.message, ...(error.expose ? { code: error.code } : {}) }
  });
}
