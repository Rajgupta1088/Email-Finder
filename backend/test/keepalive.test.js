import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import express from 'express';
import { generateKeyPair, SignJWT } from 'jose';
import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { createKeepAliveRoutes, keepAliveReport } from '../src/keepalive/routes.js';
import { defaultSettings, parseSchedulerConfig, productionHealthUrl, reportAudience, resolveTarget, sha256, targetUrl } from '../src/keepalive/policy.js';
import { githubConfig, publishGitHubVariable, readConfiguration, seedRenderTarget } from '../src/keepalive/configuration.js';
import { probe, probeWithRetries } from '../src/keepalive/probe.js';
import { verifyGitHubReportToken } from '../src/keepalive/reportAuth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { authRoutes, disconnectAuth, protectWrites, requireUser } from '../src/services/auth.js';
import { connectDatabase, disconnectDatabase, getStore } from '../src/services/store.js';
import { dueTargets, runKeepAlive } from '../../scripts/render-keepalive.mjs';
import { testAdmin } from '../authTestSupport.js';

const headers = { 'Content-Type': 'application/json', 'X-Finder-Request': '1' };
const reportSecret = 'fixture-only-report-secret-32-characters';
const testUrl = 'https://1.1.1.1/health';
let server;
let fixtureServer;
let base;
let fixtureBase;
let admin;
let fixtureAdmin;
let directory;
let databaseFile;
let published;
let releaseCheck;
let enteredCheck;
let rejectedPublish;

before(async () => {
  config.mongoUri = '';
  process.env.KEEPALIVE_SECRET = reportSecret;
  process.env.GITHUB_TOKEN = 'test-variable-token';
  process.env.GITHUB_OWNER = 'example-owner';
  process.env.GITHUB_REPOSITORY = 'example-repo';
  directory = await mkdtemp(join(tmpdir(), 'email-finder-keepalive-'));
  databaseFile = join(directory, 'database.sqlite');
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await testAdmin(`${base}/api`);

  const fixture = express();
  fixture.use(express.json());
  fixture.post('/api/keepalive/report', ...keepAliveReport);
  fixture.use('/api', protectWrites);
  fixture.use('/api/auth', authRoutes);
  fixture.use('/api', requireUser);
  fixture.use('/api/keepalive', createKeepAliveRoutes({
    async check() {
      enteredCheck?.();
      if (releaseCheck) await releaseCheck;
      return { timestamp: new Date().toISOString(), success: true, failure: null, httpStatusCode: 200, responseTimeMs: 7 };
    },
    async publish(_github, value) {
      if (rejectedPublish) throw rejectedPublish;
      published = JSON.parse(value);
    }
  }));
  fixture.use(errorHandler);
  fixtureServer = fixture.listen(0, '127.0.0.1');
  await once(fixtureServer, 'listening');
  fixtureBase = `http://127.0.0.1:${fixtureServer.address().port}/api`;
  fixtureAdmin = admin;
  config.databaseFile = databaseFile;
  await connectDatabase();
});

after(async () => {
  for (const instance of [server, fixtureServer]) {
    if (instance) await new Promise(resolve => instance.close(resolve));
  }
  disconnectAuth();
  await disconnectDatabase();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const write = (method, value) => ({ method, headers, body: value === undefined ? undefined : JSON.stringify(value) });
const add = (url = testUrl) => write('POST', { name: 'Health check', url, enabled: true, intervalMinutes: null });
const data = async (response, expected = 200) => {
  assert.equal(response.status, expected);
  assert.ok((response.headers.get('content-type') || '').startsWith('application/json'));
  return (await response.json()).data;
};

test('the existing Render origin is seeded once, and local installations start empty', async () => {
  let document;
  const store = {
    readConfiguration: () => document,
    saveConfiguration(_, value) { document = value; return true; }
  };
  await seedRenderTarget(store, 'https://example.com');
  assert.deepEqual((await readConfiguration(store)).targets, []);
  await seedRenderTarget(store, new URL(productionHealthUrl).origin);
  assert.equal(document.targets[0].url, productionHealthUrl);
  const first = document;
  await seedRenderTarget(store, new URL(productionHealthUrl).origin);
  assert.equal(document, first);
});

test('public /health returns exactly the uncached liveness contract without a database', async () => {
  await disconnectDatabase();
  try {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ['service', 'status', 'timestamp']);
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'email-finder');
    assert.equal(new Date(body.timestamp).toISOString(), body.timestamp);
  } finally {
    await connectDatabase();
  }
});

test('management denies anonymous users, members and unverified writes', async () => {
  assert.equal((await fetch(`${base}/api/keepalive/status`)).status, 401);
  assert.equal((await fetch(`${base}/api/keepalive/targets`, { method: 'POST' })).status, 403);
  const credentials = { email: 'member@keepalive.example', password: 'fixture-password-42' };
  assert.equal((await admin(`${base}/api/auth/users`, write('POST', credentials))).status, 201);
  const login = await fetch(`${base}/api/auth/login`, write('POST', credentials));
  const cookie = login.headers.get('set-cookie').split(';')[0];
  for (const [method, path] of [['GET', '/status'], ['POST', '/sync'], ['PATCH', '/settings'], ['GET', '/history']]) {
    assert.equal((await fetch(`${base}/api/keepalive${path}`, { method, headers: { ...headers, cookie } })).status, 403);
  }
  const status = await data(await admin(`${base}/api/keepalive/status`));
  assert.equal(status.sync.state, 'pending');
  assert.equal(JSON.stringify(status).includes(reportSecret), false);
  assert.equal(JSON.stringify(status).includes(process.env.GITHUB_TOKEN), false);
});

test('normalizes public HTTPS URLs and rejects unsafe implicit destinations', async () => {
  assert.equal(targetUrl('https://EXAMPLE.COM.:443/a/../health'), 'https://example.com/health');
  await assert.doesNotReject(resolveTarget(testUrl, AbortSignal.timeout(1000)));
  for (const url of ['invalid', 'https:example.com', 'http://example.com', 'https://example.com:444/health',
    'https://login:password@example.com', 'https://example.com?token=xyz', 'https://example.com/#x',
    'https://0x7f000001', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://[fe80::1]',
    'https://10.0.0.1', 'https://169.254.169.254/', 'https://100.64.0.1/', 'https://bad.local.',
    'https://api.internal', 'https://singlelabel']) {
    assert.throws(() => targetUrl(url), url);
  }
  await assert.rejects(resolveTarget('https://example.com/health', AbortSignal.timeout(10), () => wait(50)), { name: 'TimeoutError' });
});

test('targets are canonicalized, deduplicated atomically, editable, and removable', async () => {
  const root = `${base}/api/keepalive`;
  assert.equal((await admin(`${root}/targets`, add('https://127.0.0.1/'))).status, 400);
  assert.equal((await admin(`${root}/targets`, add('http://1.1.1.1/'))).status, 400);
  const responses = await Promise.all([
    admin(`${root}/targets`, add()), admin(`${root}/targets`, add('https://1.1.1.1:443/a/../health'))
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const target = await data(responses.find(response => response.status === 201), 201);
  assert.equal(target.url, testUrl);
  assert.equal(target.intervalMinutes, null);
  const edit = await data(await admin(`${root}/targets/${target.id}`, write('PATCH', { enabled: false, intervalMinutes: 30 })));
  assert.equal(edit.enabled, false);
  const status = await data(await admin(`${root}/status`));
  assert.equal(JSON.parse(status.sync.value).targets.length, 0);
  assert.equal((await admin(`${root}/targets/${target.id}`, write('PATCH', { intervalMinutes: 11 }))).status, 400);
  assert.equal((await admin(`${root}/targets/${target.id}`, { method: 'DELETE', headers })).status, 204);
  assert.deepEqual(await data(await admin(`${root}/targets`)), []);
});

test('manual checks prevent overlap and persist with idempotent GitHub attempts, filters and pagination', async () => {
  const root = `${fixtureBase}/keepalive`;
  const target = await data(await fixtureAdmin(`${root}/targets`, add()), 201);
  let finish;
  releaseCheck = new Promise(resolve => { finish = resolve; });
  const entered = new Promise(resolve => { enteredCheck = resolve; });
  const testing = fixtureAdmin(`${root}/test/${target.id}`, write('POST', {}));
  try {
    await entered;
    assert.equal((await fixtureAdmin(`${root}/test/${target.id}`, write('POST', {}))).status, 409);
  } finally {
    finish();
    releaseCheck = null;
    enteredCheck = null;
  }
  const manual = await data(await testing);
  assert.equal(manual.source, 'manual');
  assert.equal(manual.success, true);
  assert.equal(manual.responseTimeMs, 7);
  const status = await data(await fixtureAdmin(`${root}/status`));
  const revision = sha256(status.sync.value);
  const startedAt = new Date().toISOString();
  const result = { url: target.url, timestamp: startedAt, httpStatusCode: 500, responseTimeMs: 21,
    success: false, failure: 'http', attemptNumber: 1 };
  const body = { runId: '42', runAttempt: '1', startedAt, revision, attempts: [result] };
  const send = token => fetch(`${root}/report`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  assert.equal((await send('wrong')).status, 401);
  assert.equal((await fetch(`${root}/report`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reportSecret}` },
    body: '{}'
  })).status, 400);
  for (let i = 0; i < 2; i += 1) assert.equal((await data(await send(reportSecret))).matched, 1);
  await getStore().keepAlive.recordAttempts([{
    ...manual, _id: 'old-result', timestamp: new Date(Date.now() - 31 * 86400000).toISOString()
  }]);
  await disconnectDatabase();
  await connectDatabase();
  const first = await data(await fixtureAdmin(`${root}/history?limit=1`));
  const second = await data(await fixtureAdmin(`${root}/history?limit=1&page=2`));
  assert.equal(first.total, 2);
  assert.equal(second.total, 2);
  assert.notEqual(first.items[0]._id, second.items[0]._id);
  const failed = await data(await fixtureAdmin(`${root}/history?status=failure&from=${startedAt}`));
  assert.equal(failed.total, 1);
  assert.equal(failed.items[0].httpStatusCode, 500);
  assert.equal(failed.items[0].errorMessage, 'Unexpected HTTP status.');
  const overview = await data(await fixtureAdmin(`${root}/status`));
  assert.equal(overview.metrics.successes, 1);
  assert.equal(overview.metrics.failures, 1);
  assert.equal(overview.metrics.averageResponseTimeMs, 14);
  assert.equal(overview.targets[0].failures, 1);
  assert.equal(overview.sync.state, 'observed');
});

test('saved settings and disabling are pending until GitHub accepts the new configuration', async () => {
  const root = `${fixtureBase}/keepalive`;
  const before = await data(await fixtureAdmin(`${root}/settings`));
  assert.equal(before.defaultIntervalMinutes, 10);
  assert.equal((await fixtureAdmin(`${root}/settings`, write('PATCH', { requestTimeoutMs: 0 }))).status, 400);
  const changed = await data(await fixtureAdmin(`${root}/settings`, write('PATCH', { enabled: false, retryCount: 1 })));
  assert.equal(changed.enabled, false);
  assert.equal((await data(await fixtureAdmin(`${root}/status`))).sync.state, 'pending');
  rejectedPublish = Object.assign(new Error('GitHub unavailable'), { status: 502, expose: true });
  assert.equal((await fixtureAdmin(`${root}/sync`, write('POST', {}))).status, 502);
  assert.equal((await data(await fixtureAdmin(`${root}/status`))).sync.publishedAt, null);
  rejectedPublish = undefined;
  const sync = await data(await fixtureAdmin(`${root}/sync`, write('POST', {})));
  assert.equal(sync.state, 'published');
  assert.equal(new Date(sync.publishedAt).toISOString(), sync.publishedAt);
  assert.deepEqual(published, { enabled: false, requestTimeoutMs: 20000, retryCount: 1, retryBaseMs: 30000, targets: [] });
});

test('GitHub client patches the configured variable, creates it on 404, and handles failures without leaking credentials', async () => {
  const credentials = githubConfig();
  const hits = [];
  await publishGitHubVariable(credentials, 'payload', { send: async (url, options) => {
    hits.push({ url, ...options });
    return new Response(null, { status: options.method === 'PATCH' ? 404 : 201 });
  } });
  assert.deepEqual(hits.map(hit => hit.method), ['PATCH', 'POST']);
  assert.equal(hits[0].url, 'https://api.github.com/repos/example-owner/example-repo/actions/variables/KEEPALIVE_CONFIG');
  assert.equal(hits[0].redirect, 'error');
  assert.deepEqual(JSON.parse(hits[1].body), { name: 'KEEPALIVE_CONFIG', value: 'payload' });
  await assert.rejects(publishGitHubVariable(credentials, '{}', { send: async () => new Response(null, { status: 403 }) }),
    error => error.status === 502 && !error.message.includes(credentials.token));
});

test('only signed, unexpired tokens for the expected GitHub workflow identify a reporting run', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const repository = 'Rajgupta1088/Email-Finder';
  const ref = 'refs/heads/main';
  const claims = {
    repository, repository_id: '1485633718', workflow_ref: `${repository}/.github/workflows/render-keepalive.yml@${ref}`,
    ref, event_name: 'workflow_dispatch', run_id: '42', run_attempt: '1'
  };
  const sign = (payload, { audience = reportAudience, expires = '5m' } = {}) => new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256' }).setIssuedAt().setExpirationTime(expires)
    .setIssuer('https://token.actions.githubusercontent.com').setAudience(audience).sign(privateKey);
  assert.deepEqual(await verifyGitHubReportToken(await sign(claims), publicKey), { runId: '42', runAttempt: '1' });
  const wrongWorkflow = await sign({ ...claims, workflow_ref: `${repository}/.github/workflows/other.yml@${ref}` });
  const wrongRepository = await sign({ ...claims, repository_id: '1' });
  const wrongAudience = await sign(claims, { audience: 'https://example.com' });
  const expired = await sign(claims, { expires: '5 minutes ago' });
  for (const token of [wrongWorkflow, wrongRepository, wrongAudience, expired]) {
    await assert.rejects(verifyGitHubReportToken(token, publicKey));
  }
});

test('probe classifies status, timeout and network errors, and retries with bounded exponential delays', async () => {
  const resolve = async () => ({ url: new URL(testUrl), address: '1.1.1.1', family: 4 });
  const check = get => probe(testUrl, 10, { resolve, get });
  assert.equal((await check(async () => ({ httpStatusCode: 200 }))).success, true);
  assert.equal((await check(async () => ({ httpStatusCode: 302 }))).failure, 'http');
  assert.equal((await check(async () => ({ httpStatusCode: 500 }))).httpStatusCode, 500);
  assert.equal((await check((_pinned, signal) => wait(100, null, { signal }))).failure, 'timeout');
  assert.equal((await check(async () => { throw new Error('fixture connection reset'); })).failure, 'network');
  let count = 0;
  const delays = [];
  const results = await probeWithRetries(testUrl, defaultSettings, {
    check: () => check(async () => ({ httpStatusCode: ++count === 3 ? 204 : 500 })),
    wait: async ms => { delays.push(ms); }
  });
  assert.deepEqual(delays, [30000, 60000]);
  assert.deepEqual(results.map(result => [result.attemptNumber, result.success]), [[1, false], [2, false], [3, true]]);
});

test('external runner honors cron slots, reports failures alongside successes, and skips disabled configs', async () => {
  const { requestTimeoutMs, retryCount, retryBaseMs } = defaultSettings;
  const config = { enabled: true, requestTimeoutMs, retryCount, retryBaseMs,
    targets: [{ url: testUrl, intervalMinutes: 10 }, { url: 'https://8.8.8.8/', intervalMinutes: 30 }] };
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '15', GITHUB_RUN_ATTEMPT: '1',
    KEEPALIVE_CONFIG: JSON.stringify(config), KEEPALIVE_SECRET: reportSecret
  };
  const diagnostics = [];
  let submissions = 0;
  assert.equal(dueTargets(config, 'schedule', '13 * * * *').length, 1);
  assert.equal(dueTargets(config, 'schedule', '33 * * * *').length, 2);
  const exit = await runKeepAlive(env, {
    check: async (url, _config, { onAttempt }) => {
      const success = url === testUrl;
      const result = { timestamp: new Date().toISOString(), success, failure: success ? null : 'http',
        httpStatusCode: success ? 200 : 500, responseTimeMs: 12, attemptNumber: 1 };
      onAttempt(result);
      return [result];
    },
    send: async (url, options) => {
      assert.equal(url.pathname, '/api/keepalive/report');
      assert.equal(options.headers.Authorization, `Bearer ${reportSecret}`);
      assert.equal(options.redirect, 'error');
      const report = JSON.parse(options.body);
      assert.equal(report.revision, sha256(JSON.stringify(parseSchedulerConfig(env.KEEPALIVE_CONFIG))));
      assert.deepEqual(report.attempts.map(attempt => attempt.success), [true, false]);
      if (++submissions === 1) return new Response(null, { status: 503 });
      return Response.json({ success: true, data: { matched: 2 } });
    },
    wait: async ms => assert.equal(ms, 5000),
    log: message => diagnostics.push(message)
  });
  assert.equal(exit, 1);
  assert.equal(submissions, 2);
  assert.ok(diagnostics.some(message => message.includes('Dashboard accepted 2')));
  assert.equal(diagnostics.some(message => message.includes(reportSecret) || message.includes(testUrl)), false);
  env.KEEPALIVE_CONFIG = JSON.stringify({ ...config, enabled: false });
  assert.equal(await runKeepAlive(env, {
    check: () => assert.fail('Disabled configuration started a probe'),
    send: () => assert.fail('Disabled configuration contacted Render'),
    log: () => {}
  }), 0);
});
