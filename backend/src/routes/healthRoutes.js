import { Router } from 'express';
import { config } from '../config.js';
import { checkSearchProvider } from '../services/searchService.js';
import { databaseReady, databaseType } from '../services/store.js';

const router = Router();

router.get('/', async (_req, res) => {
  let search = 'unavailable';
  try {
    await checkSearchProvider();
    search = 'ok';
  } catch {
    search = 'unavailable';
  }
  const database = databaseReady() ? 'ok' : 'unavailable';
  const healthy = database === 'ok' && search === 'ok';
  res.status(healthy ? 200 : 503).json({
    success: healthy,
    data: {
      status: healthy ? 'ok' : 'degraded', databaseType, searchProvider: config.searchProvider,
      services: {
        api: 'ok', database, search,
        mongodb: databaseType === 'mongodb' ? database : 'not_configured',
        searxng: config.searchProvider === 'searxng' ? search : 'not_configured'
      }
    }
  });
});

export default router;
