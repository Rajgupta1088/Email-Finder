import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';

// Render keeps the old process briefly when switching traffic to a new deploy.
// Only the process holding this MongoDB lease can recover or run search jobs.
export function startRenderWorker({
  start, onError, leases = mongoose.connection.db.collection('finder_worker_leases'),
  pollMs = 5_000, leaseMs = 60_000
}) {
  const key = { _id: 'search-worker' };
  const owner = randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  const expired = { $lte: ['$expiresAt', '$$NOW'] };
  const options = { timeoutMS: 8_000 };
  let acquired = false;

  const monitor = (async () => {
    await leases.updateOne(key, { $setOnInsert: { expiresAt: new Date(0) } }, { ...options, upsert: true });
    while (!signal.aborted) {
      const filter = acquired ? { ...key, owner, $expr: { $not: [expired] } } : { ...key, $expr: expired };
      const { matchedCount } = await leases.updateOne(filter, [{
        $set: { owner, expiresAt: { $add: ['$$NOW', leaseMs] } }
      }], options);
      if (!matchedCount && acquired) throw new Error('Search worker lost its MongoDB lease.');
      if (matchedCount && !acquired) {
        acquired = true;
        if (!signal.aborted) start();
      }
      await delay(pollMs, undefined, { signal });
    }
  })().catch(error => {
    if (!signal.aborted) onError(error);
  });

  return async () => {
    controller.abort();
    await monitor;
    if (acquired) await leases.updateOne({ ...key, owner }, { $set: { expiresAt: new Date(0) }, $unset: { owner: '' } }, options);
  };
}
