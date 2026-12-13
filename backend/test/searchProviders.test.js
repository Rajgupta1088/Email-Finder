import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { config as environmentConfig } from '../src/config.js';
import { readGoogleResultText } from '../src/services/googleSearch.js';
import { processSearchJob } from '../src/services/jobService.js';
import { parseSearchFormula } from '../src/services/searchFormula.js';
import { searchWebsiteBatches, testSearch } from '../src/services/searchService.js';
import { planSearchLocations, searchLocationKey } from '../src/services/searchLocations.js';
import { createSqliteStore } from '../src/services/sqliteStore.js';

const config = { ...environmentConfig, exaApiKey: '' };
const formulaQuery = '"logistics" "Mumbai" ("info@" OR "contact@")';
const input = { mode: 'formula', query: formulaQuery, category: 'logistics', city: 'Mumbai', country: 'India',
  targetEmails: 50, emailType: 'all', verificationRequired: true, strategies: ['exact'] };
const formula = parseSearchFormula(formulaQuery);
const resultA = 'https://first-business.test/contact';
const resultB = 'https://other-business.test/contact';

async function provider(t, handler, kind = 'searxng') {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture.test');
    requests.push({ url, headers: req.headers });
    const response = handler(url, requests.length);
    res.writeHead(response.status || 200, { 'Content-Type': 'application/json', ...response.headers });
    res.end(JSON.stringify(response.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const settings = { ...config, searchProvider: kind, searxngUrl: endpoint, braveSearchApiKey: 'fixture-key',
    googleSearchApiKey: 'fixture-google-key', googleSearchEngineId: 'fixture-engine', serpApiKey: '',
    searchTimeoutMs: 10000, searchMaxRetries: 2, searchRequestIntervalMs: 0, searchMaxPagesPerQuery: 3, searchMaxRequests: 20 };
  let clock = 100_000;
  const delays = [];
  const providerHost = { brave: 'api.search.brave.com', google: 'www.googleapis.com', serpapi: 'serpapi.com' }[kind];
  const runtime = { settings, schedule: new Map(), now: () => clock,
    sleep: async ms => { delays.push(ms); clock += ms; },
    ...(providerHost ? { http: { get: (url, options) => {
      assert.equal(new URL(url).hostname, providerHost);
      if (kind === 'google') assert.equal(new URL(url).pathname, '/customsearch/v1');
      if (kind === 'serpapi') assert.equal(new URL(url).pathname, '/search.json');
      return axios.get(endpoint + '/search', options);
    } } } : {})
  };
  return { requests, runtime, delays };
}

test('Google mode follows Google cursors through the last page and saves website contacts', async t => {
  const fixture = await provider(t, url => {
    const start = Number(url.searchParams.get('start'));
    const link = { 1: resultA, 11: resultA, 21: 'ftp://unsupported.test/', 31: resultB }[start];
    const queries = start < 31 ? { nextPage: [{ startIndex: start + 10 }] } : {};
    return { body: { kind: 'customsearch#search', queries, items: [{ link }] } };
  }, 'google');
  fixture.runtime.settings.searchProvider = 'wikidata';
  const query = '"freight forwarder" Moscow';
  const { job, store } = await runJob(t, fixture.runtime, { mode: 'google', query, country: '', city: '' });
  assert.deepEqual(fixture.requests.map(({ url }) => Number(url.searchParams.get('start'))), [1, 11, 21, 31]);
  assert.ok(fixture.requests.every(({ url }) => url.searchParams.get('q') === query &&
    url.searchParams.get('key') === 'fixture-google-key' && url.searchParams.get('cx') === 'fixture-engine'));
  assert.equal(job.execution.provider, 'google');
  assert.equal(job.execution.resultPages, 4);
  assert.equal(job.execution.websitesProcessed, 2);
  assert.equal(job.verifiedEmailsFound, 2);
  const { emails } = store.listEmails({ page: 1, limit: 10, searchJobId: job._id });
  assert.deepEqual([...new Set(emails.map(email => email.sourceUrl))].sort(), [resultA, resultB]);
});

test('Google mode uses SerpApi for organic Google pages without Custom Search credentials', async t => {
  const fixture = await provider(t, url => {
    const start = url.searchParams.get('start');
    return { body: { search_metadata: { status: 'Success' },
      organic_results: [{ link: start === '0' ? resultA : resultB }],
      ads: [{ link: 'https://advertiser.test/' }],
      serpapi_pagination: start === '0' ? { next: 'https://serpapi.com/search.json?start=10' } : undefined } };
  }, 'serpapi');
  Object.assign(fixture.runtime.settings, { serpApiKey: 'serpapi-fixture-key', googleSearchApiKey: '', googleSearchEngineId: '' });
  const query = 'logistics companies in ghaziabad';
  const { job, store } = await runJob(t, fixture.runtime, { mode: 'google', query });
  assert.deepEqual(fixture.requests.map(({ url }) => url.searchParams.get('start')), ['0', '10']);
  assert.ok(fixture.requests.every(({ url }) => url.searchParams.get('engine') === 'google' &&
    url.searchParams.get('q') === query && url.searchParams.get('api_key') === 'serpapi-fixture-key'));
  assert.equal(job.execution.provider, 'google');
  assert.equal(job.execution.resultPages, 2);
  assert.equal(job.execution.websitesProcessed, 2);
  const { emails } = store.listEmails({ page: 1, limit: 10, searchJobId: job._id });
  assert.deepEqual([...new Set(emails.map(email => email.sourceUrl))].sort(), [resultA, resultB]);
});

test('SerpApi distinguishes empty Google results from exhausted search quota', async t => {
  const fixture = await provider(t, (_url, count) => count === 1 ? { body: {
    search_metadata: { status: 'Success' }, error: "Google hasn't returned any results for this query."
  } } : { status: 429, body: { error: 'Your account has run out of searches.' } }, 'serpapi');
  fixture.runtime.settings.serpApiKey = 'serpapi-fixture-key';
  const criteria = { mode: 'google', query: 'business websites' };
  const result = await testSearch(criteria, null, fixture.runtime);
  assert.equal(result.resultCount, 0);
  await assert.rejects(testSearch(criteria, null, fixture.runtime), { code: 'PROVIDER_QUOTA' });
  assert.equal(fixture.requests.length, 2);
});

test('the dedicated SerpApi key applies only to jobs that explicitly select it', async t => {
  const serp = await provider(t, () => ({ body: { search_metadata: { status: 'Success' },
    organic_results: [{ link: resultA }] } }), 'serpapi');
  const google = await provider(t, () => ({ body: { kind: 'customsearch#search', items: [{ link: resultB }] } }), 'google');
  for (const { runtime } of [serp, google]) runtime.settings.serpApiFinderKey = 'fixture-dedicated-key';
  const input = { mode: 'google', query: 'Logistics companies in Mumbai' };
  const { job, store } = await runJob(t, serp.runtime, { ...input, googleProvider: 'serpapi' });
  assert.equal(store.getJob(job._id).googleProvider, 'serpapi');
  assert.equal(job.execution.provider, 'serpapi');
  assert.equal(serp.requests[0].url.searchParams.get('api_key'), 'fixture-dedicated-key');
  assert.equal(serp.requests[0].url.searchParams.has('key'), false);

  await runJob(t, google.runtime, input);
  assert.equal(google.requests[0].url.searchParams.get('key'), 'fixture-google-key');
  assert.equal(google.requests[0].url.searchParams.has('api_key'), false);
});

test('Google result text keeps the exact query and stops at the requested page count', async t => {
  const query = 'care in [Belleville] "gmail.com" -org -edu -gov';
  const fixture = await provider(t, url => {
    const start = Number(url.searchParams.get('start'));
    return { body: { search_metadata: { status: 'Success' },
      organic_results: [{ link: `https://care-example.test/page-${start}`, title: 'Belleville care', snippet: `Contact care-${start}@gmail.com.` }],
      serpapi_pagination: { next: `https://serpapi.com/search.json?start=${start + 10}` } } };
  }, 'serpapi');
  fixture.runtime.settings.serpApiKey = 'serpapi-fixture-key';
  const report = await readGoogleResultText(query, 2, fixture.runtime);
  assert.equal(report.pagesRead, 2);
  assert.deepEqual(report.results.map(result => result.snippet), ['Contact care-0@gmail.com.', 'Contact care-10@gmail.com.']);
  assert.deepEqual(report.results.map(result => result.url), ['https://care-example.test/page-0', 'https://care-example.test/page-10']);
  assert.deepEqual(fixture.requests.map(({ url }) => url.searchParams.get('q')), [query, query]);
});

test('Google result text preserves results when a later page cannot be fetched', async t => {
  const fixture = await provider(t, (_url, count) => count === 1 ? { body: {
    search_metadata: { status: 'Success' }, organic_results: [{ link: resultA, snippet: 'Contact information.' }],
    serpapi_pagination: { next: 'https://serpapi.com/search.json?start=10' }
  } } : { status: 429, body: { error: 'Your account has run out of searches.' } }, 'serpapi');
  fixture.runtime.settings.serpApiKey = 'serpapi-fixture-key';
  const report = await readGoogleResultText('care in Belleville', 3, fixture.runtime);
  assert.equal(report.pagesRead, 1);
  assert.equal(report.results.length, 1);
  assert.match(report.warning, /quota is exhausted/);
});

test('Google search stops at the verified target even when Google offers a next page', async t => {
  const fixture = await provider(t, () => ({ body: { kind: 'customsearch#search',
    queries: { nextPage: [{ startIndex: 11 }] }, items: [{ link: resultB }] } }), 'google');
  const { job } = await runJob(t, fixture.runtime, { mode: 'google', query: 'freight forwarder in Moscow', targetEmails: 1 });
  assert.equal(job.status, 'completed');
  assert.equal(job.verifiedEmailsFound, 1);
  assert.equal(fixture.requests.length, 1);
});

test('Google quota and per-minute limit responses stay distinguishable', async t => {
  const input = { mode: 'google', query: 'business websites' };
  for (const [reason, code, count] of [
    ['dailyLimitExceeded', 'PROVIDER_QUOTA', 1], ['userRateLimitExceeded', 'PROVIDER_RATE_LIMIT', 3]
  ]) {
    await t.test(reason, async sub => {
      const fixture = await provider(sub, () => ({ status: 403, body: { error: { errors: [{ reason }] } } }), 'google');
      await assert.rejects(testSearch(input, null, fixture.runtime), { code });
      assert.equal(fixture.requests.length, count);
    });
  }
});

test('Google project access denial explains that the key was loaded and Google refused permission', async t => {
  const fixture = await provider(t, () => ({ status: 403, body: { error: {
    message: 'Permission denied on the service.',
    errors: [{ reason: 'forbidden' }], details: [{ reason: 'ACCESS_DENIED' }]
  } } }), 'google');
  await assert.rejects(testSearch({ mode: 'google', query: 'business websites' }, null, fixture.runtime),
    { code: 'PROVIDER_AUTH', message: /key was loaded.*lacks Custom Search JSON API access/ });
  assert.equal(fixture.requests.length, 1);
});

test('Google reports a project without access and an invalid engine ID as configuration errors', async t => {
  for (const [status, error, message] of [
    [403, { message: 'This project does not have the access to Custom Search JSON API.' }, /project has no Custom Search JSON API access/],
    [400, { errors: [{ reason: 'invalid', location: 'cx' }] }, /rejected the Search Engine ID/]
  ]) {
    await t.test(String(status), async sub => {
      const fixture = await provider(sub, () => ({ status, body: { error } }), 'google');
      await assert.rejects(testSearch({ mode: 'google', query: 'business websites' }, null, fixture.runtime),
        { code: 'PROVIDER_AUTH', message });
    });
  }
});

async function runJob(t, runtime, changes = {}) {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...input, ...changes });
  await processSearchJob(job._id, {
    store, settings: runtime.settings,
    findBatches: (criteria, parsed, execution) => searchWebsiteBatches(criteria, parsed, { ...execution, ...runtime }),
    crawl: async url => ({ failed: false, emails: (url === resultA ?
      ['info@first-business.test', 'INFO@FIRST-BUSINESS.TEST', 'sales@first-business.test'] : ['contact@other-business.test'])
      .map(email => ({ email, sourceUrl: url })) }),
    verify: async (_store, addresses) => new Map(addresses.map(address => [address, {
      status: address.startsWith('info@') ? 'catch_all' : 'verified', domainValidated: true
    }]))
  });
  return { job: store.getJob(job._id), store };
}

test('Auto Finder runs distinct web queries through Exa and saves addresses from the company sites', async t => {
  const queries = [];
  const runtime = {
    settings: { ...config, searchProvider: 'wikidata', searchRequestIntervalMs: 0 },
    schedule: new Map(),
    request: async (url, options) => {
      assert.equal(new URL(url).hostname, 'mcp.exa.ai');
      assert.equal(options.method, 'POST');
      assert.equal(options.data.params.name, 'web_search_exa');
      assert.ok(options.data.params.arguments.objective);
      assert.equal(options.headers['x-api-key'], undefined);
      queries.push(options.data.params.arguments.query);
      const company = queries.length === 1 ? resultA : resultB;
      const message = { jsonrpc: '2.0', id: 1,
        result: { content: [{ type: 'text', text: `Title: Official company website\nURL: ${company}\nHighlights: Company page` }] } };
      return { data: `event: message\ndata: ${JSON.stringify(message)}\n\n` };
    }
  };
  const { job, store } = await runJob(t, runtime, { mode: 'category', city: 'Ghaziabad', webResearch: true,
    targetBasis: 'published', targetEmails: 2, scanAll: true, strategies: ['exact', 'contact'] });
  assert.equal(job.execution.provider, 'exa');
  assert.deepEqual(queries, [
    'logistics in Ghaziabad, India, official company websites',
    'logistics in Ghaziabad, India, company contact and sales pages'
  ]);
  assert.equal(job.execution.resultPages, 2);
  assert.equal(job.status, 'completed');
  assert.equal(store.exportEmails({ searchJobId: job._id }).length, 3);
});

test('Auto Finder uses authenticated Exa Search for website discovery when a key is configured', async t => {
  const apiKey = 'test-exa-key';
  const runtime = {
    settings: { ...config, searchProvider: 'wikidata', exaApiKey: apiKey, overtureEnabled: false, searchRequestIntervalMs: 0 },
    schedule: new Map(),
    request: async (url, options) => {
      assert.equal(url, 'https://api.exa.ai/search');
      assert.equal(options.method, 'POST');
      assert.equal(options.headers['x-api-key'], apiKey);
      assert.equal(options.data.query, 'logistics in Ghaziabad, India, official company websites');
      assert.match(options.data.objective, /first-party company websites/);
      assert.equal(options.data.numResults, 15);
      assert.equal(options.data.contents, undefined);
      return { data: { results: [{ url: resultA }, { url: resultA }, { title: 'No URL' }] } };
    }
  };
  const { job, store } = await runJob(t, runtime, { mode: 'category', city: 'Ghaziabad', webResearch: true,
    targetBasis: 'published', targetEmails: 2, strategies: ['exact'] });
  assert.equal(job.execution.provider, 'exa');
  assert.equal(job.execution.searchResults, 1);
  assert.equal(job.status, 'completed');
  assert.equal(store.exportEmails({ searchJobId: job._id }).length, 2);
});

test('authenticated Exa Search preserves the provider Retry-After time', async () => {
  await assert.rejects(testSearch({ ...input, mode: 'category', webResearch: true }, null, {
    settings: { ...config, searchProvider: 'exa', exaApiKey: 'test-exa-key', searchMaxRetries: 0 },
    schedule: new Map(), now: () => 100_000,
    request: async () => { throw Object.assign(new Error('Fixture rate limit'), {
      response: { status: 429, headers: { 'retry-after': '90' } }
    }); }
  }), { code: 'PROVIDER_RATE_LIMIT', retryAt: 190_000 });
});

test('an Exa rate limit leaves applicable place sources available in Auto Finder', async () => {
  const events = [];
  const batches = searchWebsiteBatches({ mode: 'category', category: 'Logistics', city: 'Ghaziabad', country: 'India',
    webResearch: true }, null, {
    settings: { ...config, searchProvider: 'wikidata', overtureEnabled: true, searchMaxRetries: 0, searchMaxQueries: 3 },
    event: async entry => events.push(entry),
    schedule: new Map(),
    lookupOverture: async () => [{ url: resultA }],
    request: async () => { throw Object.assign(new Error('Fixture rate limit'), { response: { status: 429 } }); }
  });
  assert.deepEqual((await batches.next()).value, [{ url: resultA, official: false }]);
  assert.ok(events.find(entry => entry.type === 'warning' && /exa is rate-limited/.test(entry.message)));
  assert.equal(events.find(entry => entry.type === 'query').item.directory, undefined);
  await batches.return();
});

test('Auto Finder interleaves web results with directory listings before scanning the full directory', async () => {
  const input = { mode: 'category', category: 'Dentists', city: 'Ghaziabad', country: 'India', webResearch: true };
  const websites = Array.from({ length: 25 }, (_, index) => ({ url: `https://listed-business-${index}.test/` }));
  let requestCount = 0;
  const result = [];
  for await (const batch of searchWebsiteBatches(input, null, {
    settings: { ...config, searchProvider: 'wikidata', overtureEnabled: true, searchRequestIntervalMs: 0, searchMaxQueries: 4 },
    schedule: new Map(),
    lookupOverture: async () => websites,
    request: async () => ({ data: { jsonrpc: '2.0', id: 1, result: {
      content: [{ type: 'text', text: `Title: Company\nURL: https://web-company-${++requestCount}.test/` }]
    } } })
  })) result.push(batch.map(item => item.url));
  assert.deepEqual(result.map(batch => [batch.length, new URL(batch[0]).hostname]), [
    [1, 'web-company-1.test'], [1, 'web-company-2.test'], [12, 'listed-business-0.test'],
    [1, 'web-company-3.test'], [12, 'listed-business-12.test'], [1, 'listed-business-24.test']
  ]);
});

test('location expansion tries another city in the same state only while the target is short', async t => {
  for (const targetEmails of [2, 3]) {
    await t.test(`target ${targetEmails}`, async sub => {
      const queries = [];
      const runtime = {
        settings: { ...config, searchProvider: 'wikidata', searchRequestIntervalMs: 0, searchMaxQueries: 12, searchMaxRequests: 4 },
        schedule: new Map(),
        request: async (_url, options) => {
          const query = options.data.params.arguments.query;
          queries.push(query);
          const site = query.includes('Ghaziabad') ? resultA : resultB;
          return { data: { jsonrpc: '2.0', id: 1, result: {
            content: site ? [{ type: 'text', text: `Title: Company\nURL: ${site}` }] : []
          } } };
        }
      };
      const { job, store } = await runJob(sub, runtime, { mode: 'category', country: 'India', state: 'Uttar Pradesh',
        city: 'Ghaziabad', webResearch: true, targetBasis: 'published', expandLocations: true, scanAll: true,
        targetEmails, strategies: ['exact'] });
      const searched = job.execution.locationsSearched;
      assert.equal(searched[0].city, 'Ghaziabad');
      assert.equal(job.status, 'completed');
      assert.ok(queries.every(query => query.includes('India')));
      if (targetEmails === 2) {
        assert.equal(queries.length, 1);
        assert.equal(searched.length, 1);
      } else {
        assert.equal(queries.length, 2);
        assert.equal(searched[1].state, 'Uttar Pradesh');
        const { emails } = store.listEmails({ searchJobId: job._id, forJob: true, page: 1, limit: 10 });
        assert.deepEqual(emails.find(email => email.sourceUrl === resultB).searchLocation, searched[1]);
      }
    });
  }
});

test('short rounds continue through cities in the same state, then the next state, using one saved target', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const criteria = { ...input, mode: 'category', country: 'India', state: 'Uttar Pradesh', city: 'Ghaziabad',
    strategies: ['exact'], expandLocations: true, webResearch: true, verificationRequired: false, targetBasis: 'published', targetEmails: 3 };
  const ordered = planSearchLocations(criteria, Infinity);
  const firstOtherState = ordered.findIndex(location => location.state !== criteria.state);
  assert.ok(firstOtherState > 2);
  assert.ok(ordered.slice(firstOtherState).every(location => location.state !== criteria.state));
  const remaining = [ordered[firstOtherState - 2], ordered[firstOtherState - 1], ordered[firstOtherState]];
  const remainingKeys = new Set(remaining.map(searchLocationKey));
  const attempted = ordered.filter(location => !remainingKeys.has(searchLocationKey(location)));
  const job = store.createJob(criteria);
  store.updateJob(job._id, { status: 'extracting', phase: 'Scanning', execution: { locationsSearched: attempted } });
  const email = 'saved@first-business.test';
  store.saveEmail({ ...criteria, email, normalizedEmail: email, sourceUrl: resultA, emailType: 'business' }, job._id);
  const settings = { ...config, searchProvider: 'exa', overtureEnabled: false, searchMaxQueries: 1, searchMaxRequests: 1,
    searchRequestIntervalMs: 0 };
  const requests = [];
  const run = () => processSearchJob(job._id, {
    store, settings, resume: true,
    findBatches: (criteria, formula, runtime) => searchWebsiteBatches(criteria, formula, {
      ...runtime, schedule: new Map(), request: async (_url, options) => {
        requests.push(options.data.params.arguments.query);
        return { data: { jsonrpc: '2.0', id: 1, result: {
          content: [{ type: 'text', text: `Title: Company\nURL: https://round-${requests.length}.test/` }]
        } } };
      }
    }),
    crawl: async url => ({ emails: requests.length === 1 ? [] : [{ email: `info@${new URL(url).hostname}`, sourceUrl: url }], failed: false })
  });
  assert.equal(await run(), true);
  assert.equal(store.getJob(job._id).status, 'queued');
  assert.equal(await run(), true);
  assert.equal(store.getJob(job._id).uniqueEmailsFound, 2);
  await run();
  const current = store.getJob(job._id);
  assert.equal(current.status, 'completed');
  assert.equal(current.uniqueEmailsFound, 3);
  assert.equal(current.execution.round, 3);
  assert.deepEqual(current.execution.locationsSearched.slice(-3), remaining);
  assert.ok(requests.every((query, index) => query.includes(remaining[index].city)));
});

test('a country-wide search resumes at an unsearched city and keeps its saved emails', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const original = { country: 'USA', state: '', city: '' };
  const job = store.createJob({ ...input, ...original, mode: 'category', strategies: ['exact'], expandLocations: true,
    targetBasis: 'published', webResearch: true, verificationRequired: false, targetEmails: 2 });
  const saved = 'info@first-business.test';
  store.saveEmail({ email: saved, normalizedEmail: saved, sourceUrl: resultA, emailType: 'business', ...original }, job._id);
  store.updateJob(job._id, { status: 'extracting', phase: 'Scanning', execution: { locationsSearched: [original] } });
  const queries = [];
  const settings = { ...config, searchProvider: 'exa', overtureEnabled: false, searchMaxQueries: 5, searchRequestIntervalMs: 0 };
  const found = 'contact@other-business.test';
  await processSearchJob(job._id, {
    store, resume: true, settings,
    findBatches: (criteria, parsed, runtime) => searchWebsiteBatches(criteria, parsed, {
      ...runtime, schedule: new Map(), request: async (_url, options) => {
        queries.push(options.data.params.arguments.query);
        return { data: { jsonrpc: '2.0', id: 1, result: {
          content: [{ type: 'text', text: `Title: Company\nURL: ${resultB}` }]
        } } };
      }
    }),
    crawl: async () => ({ emails: [{ email: found, sourceUrl: resultB }], failed: false })
  });
  const current = store.getJob(job._id);
  assert.equal(current.status, 'completed');
  assert.deepEqual(store.exportEmails({ searchJobId: job._id }).sort(), [found, saved].sort());
  assert.deepEqual(current.execution.locationsSearched[0], original);
  const next = current.execution.locationsSearched[1];
  assert.ok(next?.city && next?.state);
  assert.equal(next.country, 'USA');
  assert.equal(queries.length, 1);
  assert.ok(queries[0].includes(next.city));
});

test('location expansion tries the next city before draining a large directory', async () => {
  const input = { mode: 'category', category: 'Dentists', city: 'Ghaziabad', country: 'India',
    state: 'Uttar Pradesh', webResearch: true, expandLocations: true };
  const directory = Array.from({ length: 70 }, (_, index) => ({ url: `https://listed-business-${index}.test/` }));
  let targetReached = false;
  const locations = [];
  const batchSizes = [];
  for await (const batch of searchWebsiteBatches(input, null, {
    settings: { ...config, searchProvider: 'exa', overtureEnabled: true, searchMaxQueries: 12, searchRequestIntervalMs: 0 },
    targetReached: () => targetReached,
    schedule: new Map(),
    lookupOverture: async criteria => criteria.city === input.city ? directory : [],
    request: async (_url, options) => ({ data: { jsonrpc: '2.0', id: 1, result: {
      content: options.data.params.arguments.query.includes(input.city) ? [] : [{ type: 'text', text: `Title: Company\nURL: ${resultB}` }]
    } } })
  })) {
    locations.push(batch[0].location.city);
    batchSizes.push(batch.length);
    if (batch[0].location.city !== input.city) targetReached = true;
  }
  assert.deepEqual(batchSizes, [12, 1]);
  assert.equal(locations[0], input.city);
  assert.notEqual(locations[1], input.city);
});

test('a city expansion yields to a waiting job and resumes with its saved contacts', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const criteria = { ...input, mode: 'category', country: 'India', state: 'Uttar Pradesh', city: 'Ghaziabad',
    expandLocations: true, targetBasis: 'published', targetEmails: 2, verificationRequired: false };
  const fixture = await provider(t, url => ({ body: { results: [{
    url: url.searchParams.get('q').includes('Ghaziabad') ? resultA : resultB
  }] } }));
  Object.assign(fixture.runtime.settings, { overtureEnabled: false });
  const job = store.createJob(criteria);
  const options = {
    store, settings: fixture.runtime.settings,
    findBatches: (criteria, formula, runtime) => searchWebsiteBatches(criteria, formula, { ...runtime, ...fixture.runtime }),
    crawl: async url => ({ emails: [{ email: `info@${new URL(url).hostname}`, sourceUrl: url }], failed: false })
  };
  assert.equal(await processSearchJob(job._id, { ...options, shouldYield: () => true }), true);
  const queued = store.getJob(job._id);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.uniqueEmailsFound, 1);
  assert.deepEqual(queued.execution.locationsSearched.map(location => location.city), ['Ghaziabad']);
  fixture.requests.length = 0;
  await processSearchJob(job._id, { ...options, resume: true });
  const finished = store.getJob(job._id);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.uniqueEmailsFound, 2);
  assert.ok(fixture.requests.length && fixture.requests.every(({ url }) => !url.searchParams.get('q').includes('Ghaziabad')));
});

test('scan-all expansion reserves requests for later cities', async t => {
  const criteria = { mode: 'category', country: 'India', state: 'Uttar Pradesh', city: 'Ghaziabad', webResearch: true,
    targetBasis: 'published', targetEmails: 1, expandLocations: true, scanAll: true };
  const last = planSearchLocations(criteria, 8).at(-1);
  const fixture = await provider(t, url => {
    const query = url.searchParams.get('q');
    return { body: { results: [{ url: query.includes(`"${last.city}"`) ? resultB : 'ftp://ignored.test/' }] } };
  });
  Object.assign(fixture.runtime.settings, { overtureEnabled: false, searchMaxQueries: 12, searchMaxRequests: 8 });
  const { job, store } = await runJob(t, fixture.runtime, criteria);
  const searched = job.execution.locationsSearched;
  assert.equal(fixture.requests.length, 8);
  assert.ok(fixture.requests.every(({ url }) => url.searchParams.get('pageno') === '1'));
  assert.deepEqual(searched.slice(0, 3).map(location => location.state), Array(3).fill('Uttar Pradesh'));
  assert.ok(searched.every(location => location.country === 'India'));
  const { emails } = store.listEmails({ searchJobId: job._id, forJob: true, page: 1, limit: 10 });
  assert.deepEqual(emails[0].searchLocation, last);
  assert.equal(job.status, 'completed');
});

test('scan-all category jobs follow result pages beyond the ordinary per-query cap', async t => {
  const fixture = await provider(t, url => {
    const page = Number(url.searchParams.get('pageno'));
    return { body: { results: page <= 2 ? [{ url: page === 1 ? resultA : resultB }] : [] } };
  });
  Object.assign(fixture.runtime.settings, { overtureEnabled: false, searchMaxPagesPerQuery: 1, searchMaxRequests: 3 });
  const { job } = await runJob(t, fixture.runtime, { mode: 'category', city: '', targetBasis: 'published',
    targetEmails: 1, scanAll: true });
  assert.deepEqual(fixture.requests.map(({ url }) => url.searchParams.get('pageno')), ['1', '2', '3']);
  assert.equal(job.status, 'completed');
  assert.equal(job.uniqueEmailsFound, 3);
  assert.equal(job.execution.websitesProcessed, 2);
  assert.equal(job.execution.requests, 3);
});

test('SearXNG JSON pagination, filtering, deduplication, persistence and separate verification counts', async t => {
  const fixture = await provider(t, url => {
    const page = Number(url.searchParams.get('pageno'));
    return { body: { results: page <= 2 ? [{ url: page === 1 ? resultA : resultB }] : [] } };
  });
  const { job, store } = await runJob(t, fixture.runtime);
  assert.deepEqual(fixture.requests.map(({ url }) => url.searchParams.get('pageno')), ['1', '2', '3']);
  assert.match(fixture.requests[0].url.searchParams.get('q'), /\("info@" OR "contact@"\)/);
  assert.equal(fixture.requests[0].url.searchParams.get('format'), 'json');
  assert.equal(job.status, 'partial');
  assert.equal(job.execution.generatedQueries, 1);
  assert.equal(job.execution.completedQueries, 1);
  assert.equal(job.execution.searchResults, 2);
  assert.equal(job.execution.uniqueWebsites, 2);
  assert.equal(job.execution.websitesProcessed, 2);
  assert.equal(job.execution.emailsExtracted, 4);
  assert.equal(job.execution.duplicatesRemoved, 1);
  assert.equal(job.execution.domainValidatedEmails, 2);
  assert.equal(job.execution.verification.catch_all, 1);
  assert.equal(job.verifiedEmailsFound, 1);
  const { emails } = store.listEmails({ page: 1, limit: 10, searchJobId: job._id });
  assert.deepEqual(emails.map(email => email.sourceUrl).sort(), [resultA, resultB]);
  assert.ok(emails.every(email => email.discoveredAt));
});

test('successful empty provider responses remain distinguishable from errors', async t => {
  const fixture = await provider(t, () => ({ body: { results: [], unresponsive_engines: [] } }));
  const { job } = await runJob(t, fixture.runtime);
  assert.equal(job.status, 'partial');
  assert.equal(job.progress.phase, 'No matching search results');
  assert.equal(job.error, null);
  assert.equal(job.execution.failedRequests, 0);
  assert.equal((await testSearch(input, formula, fixture.runtime)).resultCount, 0);
});

test('authentication and network failures produce identifiable terminal job errors', async t => {
  for (const [status, expected, attempts] of [[403, 'PROVIDER_AUTH', 1], [503, 'PROVIDER_NETWORK', 3], [422, 'UNSUPPORTED_QUERY', 1]]) {
    await t.test(expected, async sub => {
      const fixture = await provider(sub, () => ({ status, body: { error: { code: 'FIXTURE' } } }));
      const { job } = await runJob(sub, fixture.runtime);
      assert.equal(job.status, 'failed');
      assert.equal(job.errorCode, expected);
      assert.notEqual(job.progress.phase, 'Available sources exhausted');
      assert.equal(job.execution.failedRequests, attempts);
      assert.equal(fixture.requests.length, attempts);
    });
  }
});

test('Brave handles Retry-After and per-second rate limits on plans with no monthly cap', async t => {
  const fixture = await provider(t, (_url, attempt) => attempt === 1 ? {
    status: 429, headers: { 'Retry-After': '1', 'X-RateLimit-Limit': '1,0', 'X-RateLimit-Remaining': '0,0' },
    body: { error: { code: 'RATE_LIMITED' } }
  } : { body: { type: 'search', query: { more_results_available: false }, web: { results: [{ url: resultA }] } } }, 'brave');
  const result = await testSearch(input, formula, fixture.runtime);
  assert.equal(result.resultCount, 1);
  assert.deepEqual(fixture.delays, [1000]);
  assert.equal(fixture.requests[0].headers['x-subscription-token'], 'fixture-key');
  assert.equal(fixture.requests[0].url.searchParams.get('offset'), '0');
});

test('Brave declines retries after quota exhaustion and records the actual cause', async t => {
  const fixture = await provider(t, () => ({
    status: 429, headers: { 'X-RateLimit-Limit': '2,100', 'X-RateLimit-Remaining': '1,0', 'X-RateLimit-Reset': '1,900' },
    body: { error: { code: 'QUOTA_LIMITED' } }
  }), 'brave');
  const { job } = await runJob(t, fixture.runtime);
  assert.equal(job.errorCode, 'PROVIDER_QUOTA');
  assert.match(job.error, /quota is exhausted/);
  assert.equal(job.execution.failedRequests, 1);
  assert.equal(fixture.requests.length, 1);
  assert.deepEqual(fixture.delays, []);
});

test('persistent rate limits honor backoff bounds and stay distinguishable from quota exhaustion', async t => {
  const fixture = await provider(t, () => ({ status: 429, headers: { 'Retry-After': '1' }, body: {} }));
  const { job } = await runJob(t, fixture.runtime);
  assert.equal(job.errorCode, 'PROVIDER_RATE_LIMIT');
  assert.deepEqual(fixture.delays, [1000, 1000]);
  assert.equal(fixture.requests.length, 3);
});

test('request and page limits end pagination without inventing search results', async t => {
  for (const key of ['searchMaxRequests', 'searchMaxPagesPerQuery']) {
    await t.test(key, async sub => {
      const fixture = await provider(sub, () => ({ body: { results: [{ url: resultA }] } }));
      fixture.runtime.settings[key] = 1;
      const { job } = await runJob(sub, fixture.runtime);
      assert.equal(job.status, 'partial');
      assert.equal(job.progress.phase, 'Search budget exhausted');
      assert.equal(job.execution.searchResults, 1);
      assert.equal(fixture.requests.length, 1);
    });
  }
});
