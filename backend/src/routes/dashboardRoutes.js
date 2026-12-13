import { Router } from 'express';
import { getStore } from '../services/store.js';
import { accountScope } from '../services/ownership.js';

const router = Router();

router.get('/stats', async (req, res, next) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    res.json({ success: true, data: await getStore().stats(today, accountScope(req)) });
  } catch (error) {
    next(error);
  }
});

export default router;
