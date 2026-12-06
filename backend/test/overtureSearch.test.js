import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from '../src/config.js';
import { describeSearchJob } from '../src/services/jobStatus.js';
import { overtureCategoryPatterns, overtureLocation, overtureWebsites } from '../src/services/overtureSearch.js';
import { searchWebsiteBatches } from '../src/services/searchService.js';

const input = { mode: 'category', category: 'Logistics companies', country: 'India', city: 'Mumbai', targetEmails: 25 };

test('Overture filters by location, taxonomy and operating status and returns unique websites', () => {
  const rows = [
    [72.88, 19.08, 'IN', 'Mumbai', 'logistics_service', 'https://example.test/', 'open', 0.97],
    [72.89, 19.08, 'IN', 'Greater Mumbai', 'freight_forwarder', 'https://freight.test/', 'open', 0.96],
    [72.88, 19.08, 'IN', 'Bombay', 'logistics_service', 'https://www.example.test/contact', 'open', 0.95],
    [72.88, 19.08, 'IN', 'Mumbai', 'logistics_service', 'https://closed.test/', 'permanently_closed', 0.99],
    [72.88, 19.08, 'IN', 'Mumbai', 'dentist', 'https://dentist.test/', 'open', 0.99],
    [73.00, 19.08, 'IN', 'Navi Mumbai', 'logistics_service', 'https://another-city.test/', 'open', 0.99],
    [72.88, 19.08, 'US', 'Mumbai', 'logistics_service', 'https://another-country.test/', 'open', 0.99],
    [77.60, 12.97, 'IN', 'Mumbai', 'logistics_service', 'https://outside-area.test/', 'open', 0.99],
    [72.88, 19.08, 'IN', 'Mumbai', 'logistics_service', 'https://facebook.com/business', 'open', 0.99]
  ].map(([xmin, ymin, country, locality, primary, website, operating_status, confidence]) => ({
    bbox: { xmin, ymin }, addresses: [{ country, locality }], taxonomy: { primary },
    websites: [website], operating_status, confidence
  }));
  const websites = overtureWebsites(rows, overtureLocation(input), overtureCategoryPatterns(input.category), 10);
  assert.deepEqual(websites, [
    { url: 'https://example.test/', official: true }, { url: 'https://freight.test/', official: true }
  ]);
});

test('Category search tries Overture before the configured provider', async () => {
  const calls = [];
  const batches = searchWebsiteBatches(input, null, {
    settings: { ...config, overtureEnabled: true, searchProvider: 'brave', braveSearchApiKey: '' },
    lookupOverture: async (criteria, location) => {
      calls.push({ criteria, code: location.code });
      return [{ url: 'https://freight.test/', official: true }];
    }
  });
  assert.deepEqual((await batches.next()).value, [{ url: 'https://freight.test/', official: true }]);
  assert.equal((await batches.next()).done, true);
  assert.deepEqual(calls, [{ criteria: input, code: 'IN' }]);
});

test('An Overture timeout leaves the configured fallback available', async () => {
  const events = [];
  const batches = searchWebsiteBatches(input, null, {
    settings: { ...config, overtureEnabled: true, searchProvider: 'searxng', searchMaxQueries: 2, searchMaxPagesPerQuery: 1 },
    event: async entry => events.push(entry),
    lookupOverture: async () => { throw new DOMException('Fixture timeout', 'TimeoutError'); },
    request: async () => ({ data: { results: [{ url: 'https://fallback.test/' }] } })
  });
  assert.deepEqual((await batches.next()).value, [{ url: 'https://fallback.test/', official: false }]);
  assert.equal((await batches.next()).done, true);
  assert.ok(events.some(entry => entry.type === 'warning' && entry.message.includes('Overture Places timed out')));
});

test('An empty Overture result and a rate-limited fallback are reported separately', async () => {
  const events = [];
  const batches = searchWebsiteBatches({ ...input, category: 'Dentists' }, null, {
    settings: { ...config, overtureEnabled: true, searchProvider: 'wikidata', searchMaxRetries: 0, searchMaxQueries: 2 },
    event: async entry => events.push(entry),
    lookupOverture: async () => [],
    request: async () => { throw Object.assign(new Error('Fixture rate limit'), { response: { status: 429 } }); }
  });
  assert.equal((await batches.next()).done, true);
  assert.ok(events.some(entry => entry.type === 'warning' && entry.message.includes('no company websites')));
  assert.ok(events.some(entry => entry.type === 'info' && entry.message.includes('Checking Wikidata')));
  assert.ok(events.some(entry => entry.type === 'warning' && entry.message.includes('rate-limited')));
});

test('Saved category jobs omit the obsolete capability notice and retain provider warnings', () => {
  const notice = 'Wikidata discovers official websites. Web-index strategies and search operators have limited coverage.';
  const error = 'Wikidata is rate-limited.';
  const job = { mode: 'category', execution: { warnings: [notice, error] } };
  assert.deepEqual(describeSearchJob(job).execution.warnings, [error]);
  assert.deepEqual(job.execution.warnings, [notice, error]);
});
