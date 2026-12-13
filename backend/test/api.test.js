import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../src/app.js';
import { connectDatabase, databaseType, disconnectDatabase, getStore } from '../src/services/store.js';
import { config } from '../src/config.js';
import { bulkSearchPlan } from '../src/services/bulkSearchPlan.js';

import { testAdmin } from '../authTestSupport.js';

let server;
let request;
let baseUrl;

before(async () => {
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  request = await testAdmin(baseUrl);
});

after(async () => {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test('resuming a queued bulk search keeps the same job and respects the provider cooldown', async () => {
  const oldUri = config.mongoUri;
  config.mongoUri = '';
  try {
    await connectDatabase();
    const store = getStore();
    const job = store.createJob({ mode: 'category', category: 'Furniture', query: 'Furniture, India', country: 'India',
      city: '', targetEmails: 20000, targetBasis: 'published', bulk: bulkSearchPlan(20000) });
    const cutoff = Date.now() + 600_000;
    store.updateJob(job._id, { status: 'queued', phase: 'Cooling down', uniqueEmailsFound: 66,
      execution: { moreLocations: true, providerRetryAt: cutoff } });
    const path = `${baseUrl}/search/${job._id}`;
    const read = await request(path);
    assert.equal((await read.json()).data.job.canResume, true);
    const response = await request(`${path}/continue`, { method: 'POST' });
    assert.equal(response.status, 202);
    const resumed = (await response.json()).data.job;
    assert.equal(resumed._id, job._id);
    assert.equal(resumed.status, 'queued');
    assert.equal(resumed.uniqueEmailsFound, 66);
    assert.equal(resumed.execution.providerRetryAt, cutoff);
    assert.equal(resumed.canResume, false);
    assert.equal((await request(`${path}/continue`, { method: 'POST' })).status, 409);
  } finally {
    await disconnectDatabase();
    config.mongoUri = oldUri;
  }
});

test('only Super Admin can create a user and sign-out revokes access', async () => {
  assert.equal((await fetch(baseUrl + '/emails')).status, 401);
  const headers = { 'Content-Type': 'application/json', 'X-Finder-Request': '1' };
  const body = JSON.stringify({ email: 'new.operator@example.test', password: 'test-only-password-42' });
  assert.equal((await request(baseUrl + '/auth/users', { method: 'POST', headers, body })).status, 201);
  const uppercase = JSON.stringify({ email: 'NEW.OPERATOR@EXAMPLE.TEST', password: 'test-only-password-42' });
  assert.equal((await request(baseUrl + '/auth/users', { method: 'POST', headers, body: uppercase })).status, 409);
  const signedIn = await fetch(baseUrl + '/auth/login', { method: 'POST', headers, body: uppercase });
  assert.equal(signedIn.status, 200);
  const session = signedIn.headers.get('set-cookie');
  assert.match(session, /HttpOnly/i);
  assert.match(session, /Max-Age=43200/i);
  const temporarySession = await fetch(baseUrl + '/auth/login', {
    method: 'POST', headers, body: JSON.stringify({ ...JSON.parse(body), rememberMe: false })
  });
  assert.equal(temporarySession.status, 200);
  assert.doesNotMatch(temporarySession.headers.get('set-cookie'), /Max-Age|Expires/i);
  const userHeaders = { ...headers, cookie: session.split(';')[0] };
  const identity = await fetch(baseUrl + '/auth/me', { headers: userHeaders });
  assert.equal(identity.status, 200);
  assert.deepEqual((await identity.json()).data, { email: 'new.operator@example.test', role: 'user', exaKeyConfigured: false });
  assert.equal((await fetch(baseUrl + '/auth/users', { headers: userHeaders })).status, 403);
  assert.equal((await fetch(baseUrl + '/auth/users', { method: 'POST', headers: userHeaders, body })).status, 403);
  assert.equal((await fetch(baseUrl + '/auth/logout', { method: 'POST', headers: userHeaders })).status, 200);
  assert.equal((await fetch(baseUrl + '/auth/me', { headers: userHeaders })).status, 401);
});

test('bulk account deletion protects Super Admin and revokes deleted users’ access', async () => {
  const usersUrl = baseUrl + '/auth/users';
  const loginUrl = baseUrl + '/auth/login';
  const headers = { 'Content-Type': 'application/json', 'X-Finder-Request': '1' };
  const credentials = ['bulk-one@example.test', 'bulk-two@example.test'].map(email =>
    JSON.stringify({ email, password: 'test-only-password-42' }));
  const ids = [];
  for (const body of credentials) {
    const response = await request(usersUrl, { method: 'POST', headers, body });
    assert.equal(response.status, 201);
    ids.push((await response.json()).data.id);
  }
  const loggedIn = await fetch(loginUrl, { method: 'POST', headers, body: credentials[0] });
  assert.equal(loggedIn.status, 200);
  const cookie = loggedIn.headers.get('set-cookie').split(';')[0];
  const remove = ids => ({ method: 'DELETE', headers, body: JSON.stringify({ ids }) });
  assert.equal((await fetch(usersUrl, remove(ids))).status, 401);
  const userRemoval = remove(ids);
  assert.equal((await fetch(usersUrl, { ...userRemoval, headers: { ...headers, cookie } })).status, 403);
  assert.equal((await request(usersUrl, remove([]))).status, 400);
  assert.equal((await request(usersUrl, remove(['superadmin', ...ids]))).status, 403);
  const beforeDeletion = (await (await request(usersUrl)).json()).data;
  assert.ok(ids.every(id => beforeDeletion.some(account => account.id === id)));

  const response = await request(usersUrl, remove([...ids, ids[0]]));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { deleted: 2 });
  const remaining = (await (await request(usersUrl)).json()).data;
  assert.ok(remaining.some(account => account.role === 'superadmin'));
  assert.ok(!remaining.some(account => ids.includes(account.id)));
  assert.equal((await fetch(baseUrl + '/auth/me', { headers: { cookie } })).status, 401);
  assert.equal((await fetch(loginUrl, { method: 'POST', headers, body: credentials[0] })).status, 401);
  assert.deepEqual((await (await request(usersUrl, remove(ids))).json()).data, { deleted: 0 });
});

test('Auto Finder previews 200 bulk batches and validates the new category target limits', async () => {
  const payload = { category: 'Logistics', country: 'India', targetEmails: 20000 };
  const preview = body => request(`${baseUrl}/search/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const response = await preview(payload);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.bulk, {
    batchSize: 100, planned: 200, completed: 0, running: 0, queued: 200, incomplete: 0
  });
  assert.equal((await preview({ ...payload, targetEmails: 20001 })).status, 400);
  assert.equal((await preview({ ...payload, targetBasis: 'verified' })).status, 400);
  assert.equal((await preview({ mode: 'google', query: 'Logistics', targetEmails: 20000 })).status, 400);
  const standard = await preview({ ...payload, targetEmails: 1000 });
  assert.equal(standard.status, 200);
  assert.equal((await standard.json()).data.bulk, undefined);
});

test('API returns a structured 404 for unknown routes', async () => {
  const response = await request(`${baseUrl}/not-a-route`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: { message: 'Route not found' } });
});

test('search start validates input before creating a persisted job', async () => {
  const response = await request(`${baseUrl}/search/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category: '', country: 'USA', targetEmails: 20001 })
  });
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.equal(body.error.message, 'Validation failed');
  assert.ok(body.error.details.length >= 2);
});

test('formula preview validates and generates a plan without using the database or provider', async () => {
  for (const formula of [
    'logistics in [Mumbai] "gmail.com" -org -edu -gov',
    '"logistics" "Mumbai" ("info@" OR "contact@")',
    '"logistics" "Mumbai" inurl:contact'
  ]) {
    const response = await request(`${baseUrl}/search/preview`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'formula', formula })
    });
    const { data } = await response.json();
    assert.equal(response.status, 200);
    assert.ok(data.queries.some(item => /Mumbai/.test(item.providerQuery)));
    assert.ok(data.strategies.contact);
  }
  const response = await request(`${baseUrl}/search/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'formula', formula: 'logistics (contact OR' })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.details[0].path, 'formula');
});

test('email filters reject unknown email types before accessing the database', async () => {
  const response = await request(`${baseUrl}/emails?emailType=unrestricted`);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.message, 'Invalid email type filter');
});

test('the test-query route resolves specific website formulas without external requests', async () => {
  const response = await request(`${baseUrl}/search/test-query`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'formula', formula: 'site:[harbour-freight.com] inurl:contact "info@"' })
  });
  const { data } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.query.directUrl, 'https://harbour-freight.com/');
  assert.deepEqual(data.websites, [{ url: 'https://harbour-freight.com/', official: false }]);
});

test('selected website input normalizes business links and rejects Google result URLs', async () => {
  const query = 'Logistics companies in Moscow';
  async function testWebsites(websiteUrls) {
    return request(`${baseUrl}/search/test-query`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'websites', query, websiteUrls })
    });
  }
  const response = await testWebsites(['company.test', 'https://company.test/#top', 'https://another-company.test/contact']);
  const { data } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.provider, 'websites');
  assert.equal(data.resultCount, 2);
  assert.deepEqual(data.websites.map(website => website.url), ['https://company.test/', 'https://another-company.test/contact']);

  for (const value of ['http://127.0.0.1', 'file:///contact', 'https://www.google.com/search?q=logistics']) {
    const invalid = await testWebsites([value]);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.details[0].path, 'websiteUrls.0');
  }
});

test('the Google tab plans an automatic Google query and checks credentials before starting a job', async () => {
  const query = '"freight forwarder" Moscow';
  const payload = { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'google', query, targetEmails: 100 }) };
  const response = await request(`${baseUrl}/search/preview`, payload);
  const { data } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.provider, 'google');
  assert.equal(data.queries[0].providerQuery, query);
  const original = { googleSearchApiKey: config.googleSearchApiKey, serpApiKey: config.serpApiKey };
  config.googleSearchApiKey = '';
  config.serpApiKey = '';
  try {
    const start = await request(`${baseUrl}/search/start`, payload);
    assert.equal(start.status, 502);
    const { error } = await start.json();
    assert.equal(error.code, 'PROVIDER_AUTH');
    assert.match(error.message, /GOOGLE_SEARCH_API_KEY/);
  } finally {
    Object.assign(config, original);
  }
});

test('database-dependent routes report an unavailable database as a service error', async () => {
  const response = await request(`${baseUrl}/dashboard/stats`);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.success, false);
  assert.match(body.error.message, databaseType === 'mongodb' ? /MongoDB is unavailable/ : /Local database is unavailable/);
});

test('the dedicated SerpApi search rejects missing credentials and preserves the legacy Google request', async () => {
  const criteria = { mode: 'google', query: 'Logistics companies in Mumbai', targetEmails: 50 };
  const post = (route, data) => request(`${baseUrl}/search/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data)
  });
  const selected = { ...criteria, googleProvider: 'serpapi' };
  const explicit = await post('preview', selected);
  assert.equal(explicit.status, 200);
  assert.equal((await explicit.json()).data.googleProvider, 'serpapi');
  const legacy = await post('preview', criteria);
  assert.equal((await legacy.json()).data.googleProvider, undefined);
  assert.equal((await post('preview', { ...criteria, googleProvider: 'unrecognized' })).status, 400);

  const original = { googleSearchApiKey: config.googleSearchApiKey, googleSearchEngineId: config.googleSearchEngineId,
    serpApiKey: config.serpApiKey, serpApiFinderKey: config.serpApiFinderKey };
  Object.assign(config, { googleSearchApiKey: 'fixture-google-key', googleSearchEngineId: 'fixture-engine',
    serpApiKey: '', serpApiFinderKey: '' });
  try {
    const response = await post('start', selected);
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.equal(error.code, 'PROVIDER_AUTH');
    assert.match(error.message, /SERPAPI_FINDER_API_KEY/);
  } finally {
    Object.assign(config, original);
  }
});
