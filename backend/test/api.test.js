import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../src/app.js';
import { databaseType } from '../src/services/store.js';
import { config } from '../src/config.js';

let server;
let baseUrl;

before(async () => {
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test('API returns a structured 404 for unknown routes', async () => {
  const response = await fetch(`${baseUrl}/not-a-route`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: { message: 'Route not found' } });
});

test('search start validates input before creating a persisted job', async () => {
  const response = await fetch(`${baseUrl}/search/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category: '', country: 'USA', targetEmails: 1001 })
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
    const response = await fetch(`${baseUrl}/search/preview`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'formula', formula })
    });
    const { data } = await response.json();
    assert.equal(response.status, 200);
    assert.ok(data.queries.some(item => /Mumbai/.test(item.providerQuery)));
    assert.ok(data.strategies.contact);
  }
  const response = await fetch(`${baseUrl}/search/preview`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'formula', formula: 'logistics (contact OR' })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.details[0].path, 'formula');
});

test('email filters reject unknown email types before accessing the database', async () => {
  const response = await fetch(`${baseUrl}/emails?emailType=unrestricted`);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.message, 'Invalid email type filter');
});

test('the test-query route resolves specific website formulas without external requests', async () => {
  const response = await fetch(`${baseUrl}/search/test-query`, {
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
    return fetch(`${baseUrl}/search/test-query`, {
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
  const response = await fetch(`${baseUrl}/search/preview`, payload);
  const { data } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.provider, 'google');
  assert.equal(data.queries[0].providerQuery, query);
  const original = config.googleSearchApiKey;
  config.googleSearchApiKey = '';
  try {
    const start = await fetch(`${baseUrl}/search/start`, payload);
    assert.equal(start.status, 502);
    const { error } = await start.json();
    assert.equal(error.code, 'PROVIDER_AUTH');
    assert.match(error.message, /GOOGLE_SEARCH_API_KEY/);
  } finally {
    config.googleSearchApiKey = original;
  }
});

test('database-dependent routes report an unavailable database as a service error', async () => {
  const response = await fetch(`${baseUrl}/dashboard/stats`);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.success, false);
  assert.match(body.error.message, databaseType === 'mongodb' ? /MongoDB is unavailable/ : /Local database is unavailable/);
});
