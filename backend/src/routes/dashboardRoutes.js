import { Router } from 'express';
import { getStore } from '../services/store.js';

const router = Router();

router.get('/stats', async (_req, res, next) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    res.json({ success: true, data: await getStore().stats(today) });
  } catch (error) {
    next(error);
  }
});

export default router;
