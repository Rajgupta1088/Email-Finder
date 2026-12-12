import { Router } from 'express';
import { z } from 'zod';
import { searchGooglePlaces } from '../services/googlePlaces.js';

const router = Router();
const schema = z.object({
  query: z.string().trim().min(2, 'Enter a business type and location.').max(500),
  pageToken: z.string().min(1).max(4096).optional()
});

router.post('/search', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const data = await searchGooglePlaces(schema.parse(req.body), { signal: controller.signal });
    if (!controller.signal.aborted) res.json({ success: true, data });
  } catch (error) {
    if (!controller.signal.aborted) next(error);
  } finally {
    res.off('close', abort);
  }
});

export default router;
