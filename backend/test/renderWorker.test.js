import assert from 'node:assert/strict';
import test from 'node:test';
import { startRenderWorker } from '../src/services/renderWorker.js';

test('a replacement worker waits for the old process to release its lease', { timeout: 3000 }, async t => {
  let current;
  const waiting = Promise.withResolvers();
  const leases = {
    async updateOne(filter, update) {
      if (update.$setOnInsert) current ??= { expiresAt: update.$setOnInsert.expiresAt };
      else if (Array.isArray(update)) {
        const now = Date.now();
        if (filter.owner ? filter.owner !== current.owner || current.expiresAt <= now : current.expiresAt > now) {
          if (!filter.owner) waiting.resolve();
          return { matchedCount: 0 };
        }
        const { owner, expiresAt } = update[0].$set;
        current = { owner, expiresAt: new Date(now + expiresAt.$add[1]) };
      } else if (current.owner === filter.owner) current = { expiresAt: update.$set.expiresAt };
      return { matchedCount: 1 };
    }
  };
  const calls = [];
  const onError = error => assert.fail(error);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const releaseFirst = startRenderWorker({ leases, onError, pollMs: 10, start: () => { calls.push('first'); first.resolve(); } });
  t.after(releaseFirst);
  await first.promise;
  const releaseSecond = startRenderWorker({ leases, onError, pollMs: 10, start: () => { calls.push('second'); second.resolve(); } });
  t.after(releaseSecond);
  await waiting.promise;
  assert.deepEqual(calls, ['first']);
  await releaseFirst();
  await second.promise;
  assert.deepEqual(calls, ['first', 'second']);
});
