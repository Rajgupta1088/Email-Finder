import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getStore } from '../services/store.js';
import { requireAdmin } from '../services/auth.js';
import { backoffRange, intervals, maxRetries, maxTargets, maxUrlLength, schedulerConfig, sha256, targetUrl, timeoutRange } from './policy.js';
import { failureMessages, probe } from './probe.js';
import { authenticateReport } from './reportAuth.js';
import {
  findTarget, githubConfig, keepAliveError, publishGitHubVariable, readConfiguration, saveTarget,
  syncStatus, updateConfiguration, validateDestination
} from './configuration.js';

const interval = z.number().int().refine(value => intervals.includes(value), 'Choose 10, 20, 30, or 60 minutes.');
const urlInput = z.string().trim().max(maxUrlLength).transform((value, context) => {
  try {
    return targetUrl(value);
  } catch (error) {
    context.addIssue({ code: 'custom', message: error.message });
    return z.NEVER;
  }
});
const targetInput = z.strictObject({
  name: z.string().trim().min(1).max(80), url: urlInput, enabled: z.boolean(), intervalMinutes: interval.nullable()
});
const settingsInput = z.strictObject({
  enabled: z.boolean(), defaultIntervalMinutes: interval,
  requestTimeoutMs: z.number().int().min(timeoutRange.min).max(timeoutRange.max),
  retryCount: z.number().int().min(0).max(maxRetries),
  retryBaseMs: z.number().int().min(backoffRange.min).max(backoffRange.max)
}).partial();
const dateTime = z.iso.datetime({ precision: 3 });
const historyQuery = z.strictObject({
  from: dateTime.optional(), to: dateTime.optional(),
  status: z.enum(['success', 'failure']).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25)
}).refine(({ from, to }) => !from || !to || from < to, 'End date must follow the start date.');
const attemptInput = z.strictObject({
  url: urlInput, timestamp: dateTime, httpStatusCode: z.number().int().min(100).max(599).nullable(),
  responseTimeMs: z.number().int().min(0).max(120000), success: z.boolean(),
  failure: z.enum(Object.keys(failureMessages)).nullable(), attemptNumber: z.number().int().min(1).max(maxRetries + 1)
}).refine(entry => entry.success
  ? entry.failure === null && entry.httpStatusCode >= 200 && entry.httpStatusCode < 300
  : entry.failure !== null);
const reportInput = z.strictObject({
  runId: z.string().regex(/^\d{1,20}$/), runAttempt: z.string().regex(/^\d{1,10}$/),
  startedAt: dateTime, revision: z.string().regex(/^[0-9a-f]{64}$/),
  attempts: z.array(attemptInput).min(1).max(maxTargets * (maxRetries + 1))
});

const db = () => getStore().keepAlive;
const shutdown = new AbortController();
export const stopKeepAlive = () => shutdown.abort();
const noBody = z.strictObject({});
const parseId = req => z.uuid().parse(req.params.id);
const reply = (res, data, status = 200) => res.status(status).json({ success: true, data });
const route = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(next);

function limit(maximum) {
  const windows = new Map();
  return (req, res, next) => {
    const now = Date.now();
    for (const [key, window] of windows) if (window.until <= now) windows.delete(key);
    const key = req.user?.username ?? 'scheduler';
    const window = windows.get(key) ?? { until: now + 60000, count: 0 };
    if (window.count >= maximum) {
      res.set('Retry-After', String(Math.ceil((window.until - now) / 1000)));
      return next(keepAliveError(429, 'Too many monitoring requests. Try again shortly.'));
    }
    window.count += 1;
    windows.set(key, window);
    next();
  };
}

function reportRecord(target, result, source, id) {
  const { failure, ...attempt } = result;
  return {
    ...attempt, _id: id, targetId: target.id, url: target.url, source,
    status: result.success ? 'success' : 'failure', errorMessage: failure ? failureMessages[failure] : null
  };
}

async function summary(store) {
  const [current, groups] = await Promise.all([readConfiguration(store), store.summarize()]);
  const observed = new Map(groups.map(group => [JSON.stringify([group.targetId, group.url]), group]));
  const totals = { successes: 0, failures: 0, lastSuccess: null, responseTimeTotal: 0 };
  for (const group of groups) {
    totals.successes += group.successes;
    totals.failures += group.count - group.successes;
    totals.responseTimeTotal += group.responseTimeTotal;
    if (group.lastSuccess && (!totals.lastSuccess || group.lastSuccess > totals.lastSuccess)) totals.lastSuccess = group.lastSuccess;
  }
  const count = totals.successes + totals.failures;
  return {
    metrics: {
      successes: totals.successes, failures: totals.failures, lastSuccess: totals.lastSuccess,
      averageResponseTimeMs: count ? Math.round(totals.responseTimeTotal / count) : null
    },
    targets: current.targets.map(target => {
      const group = observed.get(JSON.stringify([target.id, target.url]));
      return { ...target, latest: group?.latest ?? null, successes: group?.successes ?? 0,
        failures: group ? group.count - group.successes : 0 };
    }),
    settings: current.settings,
    sync: syncStatus(current)
  };
}

export function createKeepAliveRoutes({
  check = probe, verify = validateDestination, publish = publishGitHubVariable, signal = shutdown.signal
} = {}) {
  const router = Router();
  const activeTests = new Set();
  let publishing = false;
  router.use(requireAdmin, limit(120));
  router.get('/status', route(async (_req, res) => reply(res, await summary(db()))));
  router.get('/targets', route(async (_req, res) => reply(res, (await summary(db())).targets)));
  router.post('/targets', limit(20), route(async (req, res) => {
    const values = targetInput.parse(req.body);
    await verify(values.url, signal);
    const next = await updateConfiguration(db(), current => saveTarget(current, values));
    reply(res, next.targets.at(-1), 201);
  }));
  router.patch('/targets/:id', limit(20), route(async (req, res) => {
    const id = parseId(req);
    const values = targetInput.partial().parse(req.body);
    if (values.url) await verify(values.url, signal);
    const next = await updateConfiguration(db(), current => saveTarget(current, values, id));
    reply(res, findTarget(next, id));
  }));
  router.delete('/targets/:id', route(async (req, res) => {
    const id = parseId(req);
    noBody.parse(req.body ?? {});
    await updateConfiguration(db(), current => {
      findTarget(current, id);
      return { ...current, targets: current.targets.filter(target => target.id !== id) };
    });
    res.sendStatus(204);
  }));
  router.get('/settings', route(async (_req, res) => reply(res, (await readConfiguration(db())).settings)));
  router.patch('/settings', route(async (req, res) => {
    const values = settingsInput.parse(req.body);
    const next = await updateConfiguration(db(), current => ({
      ...current, settings: { ...current.settings, ...values, updatedAt: new Date().toISOString() }
    }));
    reply(res, next.settings);
  }));
  router.get('/history', route(async (req, res) => {
    const { status, ...query } = historyQuery.parse(req.query);
    reply(res, await db().listHistory({ ...query, success: status === undefined ? undefined : status === 'success' }));
  }));
  router.post('/test/:id', limit(5), route(async (req, res) => {
    const id = parseId(req);
    noBody.parse(req.body ?? {});
    if (activeTests.has(id)) throw keepAliveError(409, 'A test is already running for this target.');
    if (activeTests.size >= 3) throw keepAliveError(429, 'Other URL tests are running. Try again shortly.');
    activeTests.add(id);
    try {
      const store = db();
      const current = await readConfiguration(store);
      const target = findTarget(current, id);
      const result = await check(target.url, current.settings.requestTimeoutMs, { signal });
      const record = reportRecord(target, { ...result, attemptNumber: 1 }, 'manual', randomUUID());
      await store.recordAttempts([record]);
      reply(res, record);
    } finally {
      activeTests.delete(id);
    }
  }));
  router.post('/sync', limit(5), route(async (req, res) => {
    noBody.parse(req.body ?? {});
    if (publishing) throw keepAliveError(409, 'A GitHub publication is already in progress.');
    const github = githubConfig();
    if (!github.enabled) throw keepAliveError(409, 'GitHub publishing is unavailable. Copy the configuration into GitHub.');
    publishing = true;
    try {
      const store = db();
      const current = await readConfiguration(store);
      const config = schedulerConfig(current);
      await Promise.all(config.targets.map(({ url }) => verify(url, signal)));
      const value = JSON.stringify(config);
      await publish(github, value, { signal });
      const publication = { revision: sha256(value), timestamp: new Date().toISOString() };
      const next = await updateConfiguration(store, latest => ({ ...latest, publication }));
      reply(res, syncStatus(next));
    } finally {
      publishing = false;
    }
  }));
  return router;
}

export const keepAliveReport = [
  async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try {
      req.keepAliveIdentity = await authenticateReport(req.get('Authorization') ?? '');
    } catch {
      return next(keepAliveError(503, 'GitHub identity verification is temporarily unavailable.'));
    }
    if (!req.keepAliveIdentity) return next(keepAliveError(401, 'Invalid monitoring report credentials.'));
    next();
  },
  limit(40),
  route(async (req, res) => {
    const report = reportInput.parse(req.body);
    const identity = req.keepAliveIdentity;
    if (identity.runId && (identity.runId !== report.runId || identity.runAttempt !== report.runAttempt)) {
      throw keepAliveError(403, 'Report does not match the authenticated GitHub run.');
    }
    const now = Date.now();
    const started = Date.parse(report.startedAt);
    if (started < now - 86400000 || started > now + 120000 || report.attempts.some(({ timestamp }) =>
      timestamp < report.startedAt || Date.parse(timestamp) > now + 120000)) {
      throw keepAliveError(400, 'Monitoring report timestamps are out of range.');
    }
    const store = db();
    const current = await readConfiguration(store);
    const targets = new Map(current.targets.map(target => [target.url, target]));
    const records = report.attempts.flatMap(result => {
      const target = targets.get(result.url);
      if (!target) return [];
      const id = sha256(JSON.stringify([report.runId, report.runAttempt, result.url, result.attemptNumber]));
      return [reportRecord(target, result, 'github', id)];
    });
    await store.recordAttempts(records);
    const receipt = { revision: report.revision, startedAt: report.startedAt, receivedAt: new Date(now).toISOString() };
    await updateConfiguration(store, latest =>
      latest.receipt?.startedAt >= receipt.startedAt ? latest : { ...latest, receipt });
    reply(res, { matched: records.length });
  })
];
