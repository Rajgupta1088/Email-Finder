import { testAdmin } from '../authTestSupport.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { searchGooglePlaces } from '../src/services/googlePlaces.js';
import { app } from '../src/app.js';

const settings = { ...config, googlePlacesApiKey: 'fixture-key', googleSearchApiKey: '', searchRequestIntervalMs: 0 };

test('Places requests website results with attribution and follows only the supplied next-page token', async () => {
  let calls = 0;
  const http = {
    async post(url, body, options) {
      calls += 1;
      assert.equal(url, 'https://places.googleapis.com/v1/places:searchText');
      assert.equal(options.headers['X-Goog-Api-Key'], 'fixture-key');
      assert.match(options.headers['X-Goog-FieldMask'], /places\.websiteUri,places\.attributions,nextPageToken/);
      assert.deepEqual(body, calls === 1 ? { textQuery: 'Logistics in Moscow', pageSize: 20 } :
        { textQuery: 'Logistics in Moscow', pageSize: 20, pageToken: 'second-page' });
      return { data: { places: [{
        id: `place-${calls}`, displayName: { text: 'Freight Company' }, formattedAddress: 'Moscow',
        websiteUri: calls === 1 ? 'https://company.test/' : 'javascript:alert(1)',
        attributions: [{ provider: 'Business data partner', providerUri: 'https://partner.test/' }]
      }], ...(calls === 1 ? { nextPageToken: 'second-page' } : {}) } };
    }
  };
  const options = { settings, http, schedule: new Map() };
  const first = await searchGooglePlaces({ query: 'Logistics in Moscow' }, options);
  assert.deepEqual(first, { nextPageToken: 'second-page', places: [{
    id: 'place-1', name: 'Freight Company', address: 'Moscow', websiteUrl: 'https://company.test/',
    attributions: [{ name: 'Business data partner', url: 'https://partner.test/' }]
  }] });
  assert.equal(calls, 1);
  const second = await searchGooglePlaces({ query: 'Logistics in Moscow', pageToken: first.nextPageToken }, options);
  assert.equal(second.nextPageToken, null);
  assert.equal(second.places[0].websiteUrl, null);
});

test('Places rejects unauthorized keys without returning upstream request details', async () => {
  const http = { post: async () => {
    throw Object.assign(new Error('upstream request'), { response: { status: 403, data: { error: { message: 'fixture-key' } } } });
  } };
  await assert.rejects(searchGooglePlaces({ query: 'Logistics in Moscow' }, { settings, http, schedule: new Map() }),
    error => error.code === 'PROVIDER_AUTH' && /Places API \(New\)/.test(error.message) && !error.message.includes('fixture-key'));
});

test('Places passes caller cancellation to the upstream request', async () => {
  const controller = new AbortController();
  const http = { post: async (_url, _body, { signal }) => {
    controller.abort();
    assert.equal(signal.aborted, true);
    throw signal.reason;
  } };
  await assert.rejects(searchGooglePlaces({ query: 'Logistics in Moscow' }, {
    settings, http, schedule: new Map(), signal: controller.signal
  }), { code: 'SEARCH_BUDGET' });
});

test('Places validation is available locally and the endpoint disables response caching', async t => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = await testAdmin(`http://127.0.0.1:${server.address().port}/api`);
  const res = await request(`http://127.0.0.1:${server.address().port}/api/places/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: ' ' })
  });
  assert.equal(res.status, 400);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal((await res.json()).error.details[0].path, 'query');
});
