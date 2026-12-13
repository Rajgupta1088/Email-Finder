import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { disconnectAuth, getUserExaKey, initializeAuth } from '../src/services/auth.js';
import { connectDatabase, disconnectDatabase, getStore } from '../src/services/store.js';
import { processSearchJob } from '../src/services/jobService.js';
import { searchWebsiteBatches } from '../src/services/searchService.js';

test('personal Exa credentials and stored data are isolated across accounts', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'finder-personal-exa-'));
  const databaseFile = join(folder, 'finder.sqlite');
  const authFile = join(folder, 'finder-auth.sqlite');
  Object.assign(config, { databaseFile, mongoUri: '', exaApiKey: 'server-fixture-key',
    exaKeyEncryptionSecret: randomBytes(32).toString('base64'), searchMaxQueries: 1 });
  process.env.SUPER_ADMIN_EMAIL = 'admin@example.test';
  process.env.SUPER_ADMIN_PASSWORD = 'fixture-admin-password';
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    disconnectAuth();
    await disconnectDatabase();
    rmSync(authFile, { force: true });
    rmSync(databaseFile, { force: true });
    rmdirSync(folder);
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  await initializeAuth();
  await connectDatabase();
  const headers = { 'content-type': 'application/json', 'X-Finder-Request': '1' };
  const json = (method, data) => ({ method, headers, body: JSON.stringify(data) });
  const loginAs = async credentials => {
    const login = await fetch(base + '/auth/login', json('POST', credentials));
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    return (url, options) => fetch(url, { ...options, headers: { ...headers, cookie } });
  };
  const asAdmin = await loginAs({ email: 'admin@example.test', password: 'fixture-admin-password' });
  const makeUser = async email => {
    const credentials = { email, password: 'fixture-password-123' };
    const created = await asAdmin(base + '/auth/users', json('POST', credentials));
    assert.equal(created.status, 201);
    const { id } = (await created.json()).data;
    const session = await loginAs(credentials);
    return { id, email, call: (path, options) => session(base + path, options) };
  };
  const alice = await makeUser('alice@example.test');
  const bob = await makeUser('bob@example.test');
  const criteria = { mode: 'category', query: 'Logistics, India', category: 'Logistics', country: 'India', city: '', targetEmails: 50 };
  const denied = await alice.call('/search/start', json('POST', criteria));
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).error.code, 'EXA_KEY_REQUIRED');
  assert.equal((await alice.call('/search/start', json('POST', { ...criteria, mode: 'google', googleProvider: 'serpapi' }))).status, 403);
  assert.equal((await alice.call('/places/search', json('POST', { query: 'Logistics' }))).status, 403);
  assert.equal((await alice.call('/search/google-results', json('POST', { query: 'Logistics', maxPages: 1 }))).status, 403);

  for (const [user, key] of [[alice, 'alice-personal-key'], [bob, 'bob-personal-key']]) {
    const saved = await user.call('/auth/exa-key', json('PUT', { key }));
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).data, { exaKeyConfigured: true });
    const me = await user.call('/auth/me');
    assert.deepEqual((await me.json()).data, { email: user.email, role: 'user', exaKeyConfigured: true });
    assert.equal(await getUserExaKey(user.id), key);
  }
  assert.equal((await asAdmin(base + '/auth/exa-key', json('PUT', { key: 'admin-personal-key' }))).status, 403);
  const authDatabase = new DatabaseSync(authFile, { readOnly: true });
  try {
    const { exaCredential } = authDatabase.prepare('SELECT exaCredential FROM users WHERE username = ?').get(alice.id);
    assert.equal(exaCredential.split('.').length, 3);
    assert.ok(!exaCredential.includes('alice-personal-key'));
  } finally { authDatabase.close(); }
  disconnectAuth();
  await initializeAuth();
  assert.equal(await getUserExaKey(alice.id), 'alice-personal-key');
  assert.equal(await getUserExaKey(bob.id), 'bob-personal-key');
  const replacement = await alice.call('/auth/exa-key', json('PUT', { key: 'alice-replacement-key' }));
  assert.equal(replacement.status, 200);
  assert.equal(await getUserExaKey(alice.id), 'alice-replacement-key');
  assert.equal(await getUserExaKey(bob.id), 'bob-personal-key');

  const store = getStore();
  const createOwned = user => store.createJob({ ...criteria, ownerId: user.id, ownerName: user.email });
  const aliceJob = createOwned(alice);
  const bobJob = createOwned(bob);
  const legacyJob = store.createJob(criteria);
  const sharedAddress = 'sales@company.test';
  const save = (job, address, sourceUrl) => store.saveEmail({ ...criteria, ownerId: job.ownerId, ownerName: job.ownerName,
    email: address, normalizedEmail: address, emailType: 'business', sourceUrl }, job._id);
  await save(bobJob, sharedAddress, 'https://bob-source.test/');
  await save(legacyJob, 'legacy@company.test', 'https://legacy-source.test/');

  let providerKey;
  await processSearchJob(aliceJob._id, {
    store, settings: config,
    findBatches: (input, formula, options) => searchWebsiteBatches(input, formula, { ...options, schedule: new Map(),
      http: { post: async (url, _body, options) => {
        assert.equal(new URL(url).hostname, 'api.exa.ai');
        providerKey = options.headers['x-api-key'] || options.headers.authorization;
        return { data: { results: [{ url: 'https://alice-source.test/' }] } };
      } } }),
    crawl: async url => ({ emails: [{ email: sharedAddress, sourceUrl: url }], failed: false })
  });
  assert.match(providerKey, /alice-replacement-key/);

  const aliceRows = (await (await alice.call(`/emails?ownerId=${bob.id}`)).json()).data.emails;
  assert.equal(aliceRows.length, 1);
  assert.equal(aliceRows[0].sourceUrl, 'https://alice-source.test/');
  assert.equal((await alice.call(`/search/${bobJob._id}`)).status, 404);
  assert.equal((await alice.call(`/search/${bobJob._id}/emails`)).status, 404);
  assert.equal((await alice.call(`/emails/export?searchJobId=${bobJob._id}`)).status, 404);
  assert.equal((await alice.call(`/search/${bobJob._id}`, { method: 'DELETE' })).status, 404);
  const bobRows = (await (await bob.call('/emails')).json()).data.emails;
  assert.equal(bobRows[0].sourceUrl, 'https://bob-source.test/');
  assert.equal((await alice.call(`/emails/${bobRows[0]._id}`, { method: 'DELETE' })).status, 404);
  const deniedVerification = await alice.call('/emails/verify', json('POST', { ids: [bobRows[0]._id] }));
  assert.equal((await deniedVerification.json()).data.checked, 0);
  const stats = (await (await alice.call('/dashboard/stats')).json()).data;
  assert.equal(stats.totalJobs, 1);
  assert.equal(stats.totalEmails, 1);
  const all = (await (await asAdmin(base + '/emails')).json()).data.emails;
  assert.equal(all.length, 3);
  const filtered = (await (await asAdmin(base + `/emails?ownerId=${bob.id}`)).json()).data.emails;
  assert.deepEqual(filtered.map(email => email.ownerName), [bob.email]);
  const jobs = (await (await asAdmin(base + `/search?ownerId=${alice.id}`)).json()).data.jobs;
  assert.deepEqual(jobs.map(job => job._id), [aliceJob._id]);
});
