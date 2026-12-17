import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { config } from '../src/config.js';
import { bulkSearchPlan } from '../src/services/bulkSearchPlan.js';
import { crawlWebsite } from '../src/services/crawlerService.js';
import { processSearchJob, recoverSearchJobs } from '../src/services/jobService.js';
import { searchWebsiteBatches } from '../src/services/searchService.js';
import { SearchProviderError } from '../src/services/searchProviders.js';
import { createSqliteStore } from '../src/services/sqliteStore.js';

const input = (targetEmails = 20000) => ({
  mode: 'category', targetEmails, bulk: bulkSearchPlan(targetEmails), targetBasis: 'published',
  category: 'Logistics', query: 'Logistics, India', country: 'India', city: '', emailType: 'business'
});
const contact = (email, sourceUrl) => ({ email, sourceUrl });
const furniture = { ...input(1001), category: 'Furniture', query: 'Furniture, India', expandLocations: false };
const fakeProvider = { ...config, searchProvider: 'searxng', overtureEnabled: false, searchMaxRetries: 0,
  searchMaxQueries: 3, searchMaxPagesPerQuery: 1, searchRequestIntervalMs: 1, bulkSearchWorkers: 2 };

test('a bulk job yields after a saved result batch and resumes the same location', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(furniture);
  const visits = [];
  const options = {
    store, settings: { ...config, bulkSearchWorkers: 1 },
    findBatches: async function* () {
      yield [{ url: 'https://first.test/' }];
      yield [{ url: 'https://second.test/' }];
    },
    crawl: async url => {
      const host = new URL(url).hostname;
      visits.push(host);
      return { attempts: 1, emails: [contact(`sales@${host}`, url)] };
    }
  };

  assert.equal(await processSearchJob(job._id, { ...options, shouldYield: () => visits.length > 0 }), true);
  assert.equal(store.getJob(job._id).status, 'queued');
  assert.deepEqual(store.getBulkCheckpoints(job._id), ['site:first.test']);
  await processSearchJob(job._id, { ...options, resume: true });
  assert.deepEqual(visits, ['first.test', 'second.test']);
  assert.deepEqual(store.exportEmails({ searchJobId: job._id }), ['sales@first.test', 'sales@second.test']);
});

test('a 20,000-email job uses 200 batches, crawls in parallel, and caps globally new results', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const prior = store.createJob(input());
  const known = 'known@company.test';
  store.saveEmail({ ...contact(known, 'https://company.test/'), normalizedEmail: known, emailType: 'business' }, prior._id);
  const job = store.createJob(input());
  const sites = Array.from({ length: 230 }, (_, index) => ({ url: `https://company-${index}.test/contact` }));
  const crawled = new Set();
  let active = 0;
  let peak = 0;
  await processSearchJob(job._id, {
    store, settings: { ...config, bulkSearchWorkers: 4 },
    findBatches: async function* () { yield [...sites, ...sites]; },
    crawl: async url => {
      assert.ok(!crawled.has(url));
      crawled.add(url);
      peak = Math.max(peak, ++active);
      await setTimeout(1);
      active -= 1;
      const domain = new URL(url).hostname;
      return { attempts: 1, emails: [contact(known, url), ...Array.from({ length: 99 }, (_, index) =>
        contact(`team${index}@${domain}`, url))] };
    }
  });
  const finished = store.getJob(job._id);
  // Per-job parallelism is bounded by the process-wide worker budget.
  assert.equal(peak, Math.min(4, config.bulkSearchWorkers));
  assert.equal(finished.status, 'completed');
  assert.deepEqual(finished.bulk, { batchSize: 100, planned: 200, completed: 200, running: 0, queued: 0, incomplete: 0 });
  assert.ok(crawled.size > 200 && crawled.size < sites.length);
  const exported = store.exportEmails({ searchJobId: job._id });
  assert.equal(exported.length, 20000);
  assert.ok(!exported.includes(known));
  assert.equal(store.stats(new Date(0)).totalEmails, 20001);
  const { emails } = store.listEmails({ page: 1, limit: 1, searchJobId: job._id, forJob: true });
  assert.match(emails[0].sourceUrl, /\/contact$/);
});

test('startup resumes a partial bulk job from its saved contacts and crawl checkpoints', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'finder-bulk-'));
  const file = join(directory, 'test.sqlite');
  let store = createSqliteStore(DatabaseSync, file);
  try {
    const job = store.createJob({ ...input(1001), verificationRequired: true });
    const settings = { ...config, bulkSearchWorkers: 2 };
    const first = 'https://first.test/contact';
    const second = 'https://second.test/contact';
    const verify = async (_, addresses) => new Map(addresses.map(address => [address, { status: 'verified' }]));
    await processSearchJob(job._id, {
      store, settings, verify,
      findBatches: async function* () {
        yield [{ url: first }];
        throw new SearchProviderError('PROVIDER_QUOTA', 'Provider quota is exhausted');
      },
      crawl: async url => ({ emails: [contact('info@first.test', url)] })
    });
    assert.equal(store.getJob(job._id).status, 'partial');
    assert.equal(store.getJob(job._id).execution.moreLocations, true);
    assert.equal(store.getJob(job._id).verifiedEmailsFound, 1);
    assert.deepEqual(store.exportEmails({ searchJobId: job._id }), ['info@first.test']);
    store.close();
    store = createSqliteStore(DatabaseSync, file);
    const recovered = new Map();
    await recoverSearchJobs({ store, queue: (id, options) => recovered.set(id, options) });
    assert.deepEqual([...recovered], [[job._id, { resume: true }]]);
    assert.equal(store.getJob(job._id).status, 'queued');
    await processSearchJob(job._id, {
      store, settings, verify, ...recovered.get(job._id),
      findBatches: async function* () { yield [{ url: first }, { url: second }]; },
      crawl: async url => {
        assert.equal(url, second);
        return { emails: [contact('info@first.test', url), contact('info@second.test', url)] };
      }
    });
    const continued = store.getJob(job._id);
    assert.equal(continued.status, 'partial');
    assert.equal(continued.execution.moreLocations, false);
    assert.equal(continued.uniqueEmailsFound, 2);
    assert.equal(continued.verifiedEmailsFound, 2);
    assert.deepEqual(store.exportEmails({ searchJobId: job._id }), ['info@first.test', 'info@second.test']);
  } finally {
    store.close();
    rmSync(file);
    rmdirSync(directory);
  }
});

test('the last bulk batch uses parallel crawls and saves only the remaining emails', { timeout: 3000 }, async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(furniture);
  for (let index = 0; index < 998; index += 1) {
    const email = `team${index}@saved.test`;
    const batch = index === 997 ? 10 : Math.floor(index / 100);
    store.saveBulkEmail({ ...contact(email, 'https://saved.test/'), normalizedEmail: email, emailType: 'business' }, job._id, batch);
  }

  const saveBulkEmail = store.saveBulkEmail;
  let writes = 0;
  let peakWrites = 0;
  t.mock.method(store, 'saveBulkEmail', async (...args) => {
    peakWrites = Math.max(peakWrites, ++writes);
    try {
      await setTimeout(1);
      return saveBulkEmail(...args);
    } finally {
      writes -= 1;
    }
  });

  const crawlersReady = Promise.withResolvers();
  let crawls = 0;
  await processSearchJob(job._id, {
    store, settings: fakeProvider, resume: true,
    findBatches: async function* () { yield [{ url: 'https://first.test/' }, { url: 'https://second.test/' }]; },
    crawl: async url => {
      if (++crawls === 2) crawlersReady.resolve();
      await crawlersReady.promise;
      const host = new URL(url).hostname;
      return { emails: Array.from({ length: 5 }, (_, index) => contact(`team${index}@${host}`, url)) };
    }
  });
  assert.equal(peakWrites, Math.min(3, config.bulkSearchWorkers));
  assert.equal(store.getJob(job._id).status, 'completed');
  assert.equal(store.exportEmails({ searchJobId: job._id }).length, 1001);
});

test('bulk search saves contacts before fetching the next page and stops fetching at the target', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(furniture);
  for (let index = 0; index < 999; index += 1) {
    const email = `team${index}@saved.test`;
    store.saveBulkEmail({ ...contact(email, 'https://saved.test/'), normalizedEmail: email, emailType: 'business' },
      job._id, Math.floor(index / 100));
  }

  const firstPage = 'https://quick-business.test/contact';
  const secondPage = 'https://quick-business.test/work-with-us';
  const pages = new Map([
    [firstPage, '<a href="mailto:info@quick-business.test">Contact</a><a href="/work-with-us">Sales enquiries</a>'],
    [secondPage, '<a href="mailto:sales@quick-business.test">Sales</a>']
  ]);
  const interrupt = new AbortController();
  const requests = [];
  const contactsAtFollowUp = [];
  const options = {
    store, settings: fakeProvider,
    findBatches: async function* () { yield [{ url: firstPage }]; },
    crawl: (url, settings) => crawlWebsite(url, { ...settings, async fetchPage(page) {
      requests.push(page);
      if (page === secondPage) {
        contactsAtFollowUp.push(store.exportEmails({ searchJobId: job._id }).length);
        if (!interrupt.signal.aborted) {
          interrupt.abort();
          return null;
        }
      }
      return { data: pages.get(page) || '', headers: { 'content-type': 'text/html' } };
    } })
  };

  await processSearchJob(job._id, { ...options, interrupt: interrupt.signal });
  assert.deepEqual(store.getBulkCheckpoints(job._id), []);
  await processSearchJob(job._id, { ...options, resume: true });

  assert.deepEqual(requests, [firstPage, secondPage, firstPage, secondPage]);
  assert.deepEqual(contactsAtFollowUp, [1000, 1000]);
  assert.equal(store.getJob(job._id).status, 'completed');
  const saved = store.exportEmails({ searchJobId: job._id });
  assert.equal(saved.length, 1001);
  assert.ok(saved.includes('info@quick-business.test') && saved.includes('sales@quick-business.test'));
});

test('a rate-limited bulk job keeps its results and recovers its scheduled retry', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(input(1001));
  const first = 'https://first.test/contact';
  const second = 'https://second.test/contact';
  const retryAt = Date.now() + 180_000;
  const options = { store, settings: { ...config, bulkSearchWorkers: 2 } };
  const continuation = await processSearchJob(job._id, {
    ...options,
    findBatches: async function* (_input, _formula, { event }) {
      yield [{ url: first }];
      await event({ type: 'warning', code: 'PROVIDER_RATE_LIMIT', message: 'Provider cooling down', retryAt });
    },
    crawl: async url => ({ emails: [contact('info@first.test', url)] })
  });
  assert.deepEqual(continuation, { notBefore: retryAt });
  const queued = store.getJob(job._id);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.uniqueEmailsFound, 1);
  assert.equal(queued.execution.providerRetryAt, retryAt);
  const recovered = [];
  await recoverSearchJobs({ store, queue: (id, opts) => recovered.push([id, opts]) });
  assert.deepEqual(recovered, [[job._id, { resume: true, notBefore: retryAt }]]);

  await processSearchJob(job._id, {
    ...options, resume: true,
    findBatches: async function* () { yield [{ url: first }, { url: second }]; },
    crawl: async url => {
      assert.equal(url, second);
      return { emails: [contact('info@second.test', url)] };
    }
  });
  const result = store.getJob(job._id);
  assert.equal(result.status, 'partial');
  assert.equal(result.execution.providerRetryAt, undefined);
  assert.equal(result.uniqueEmailsFound, 2);
});

test('manual resume skips the completed query and the interrupted query', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(furniture);
  const queries = [];
  const schedule = new Map();
  const findBatches = (input, formula, options) => searchWebsiteBatches(input, formula, { ...options, schedule,
    request: async (_url, { params }) => {
      const index = queries.push(params.q);
      if (index === 2) throw Object.assign(new Error('Rate limited'), { response: { status: 429, headers: { 'retry-after': '60' } } });
      return { data: { results: [{ url: `https://company-${index}.test/contact` }] } };
    } });
  const options = { store, settings: fakeProvider, findBatches,
    crawl: async url => ({ attempts: 1, emails: [contact(`info@${new URL(url).hostname}`, url)] }) };

  await processSearchJob(job._id, options);
  const queued = store.getJob(job._id);
  assert.equal(queued.canResume, true);
  assert.equal(queued.uniqueEmailsFound, 1);
  assert.equal(queries.length, 2);
  assert.equal(store.requestBulkResume(queued, 'Resume requested'), true);
  assert.equal(store.requestBulkResume(queued, 'Resume requested again'), false);
  schedule.clear();
  await processSearchJob(job._id, { ...options, resume: true });

  const resumed = store.getJob(job._id);
  assert.equal(resumed.resumeRequestedAt, null);
  assert.equal(resumed.uniqueEmailsFound, 2);
  assert.equal(queries.length, 3);
  assert.equal(new Set(queries).size, 3);
});

test('bulk discovery fetches ahead of the crawl without advancing the saved page early', async t => {
  for (const interrupted of [false, true]) {
    await t.test(interrupted ? 'restart recrawls the cached page' : 'the next page is fetched only once', { timeout: 3000 }, async sub => {
      const store = createSqliteStore(DatabaseSync, ':memory:');
      sub.after(() => store.close());
      const job = store.createJob(furniture);
      const stop = new AbortController();
      const nextPageReady = Promise.withResolvers();
      const pages = [];
      const crawled = [];
      async function* findBatches(input, formula, options) {
        for await (const websites of searchWebsiteBatches(input, formula, {
          ...options, schedule: new Map(), request: async (_url, { params }) => {
            pages.push(params.pageno);
            return { data: { results: [{ url: `https://company-${params.pageno}.test/contact` }] } };
          }
        })) {
          if (websites[0].url === 'https://company-2.test/contact') {
            nextPageReady.resolve(store.getBulkQueryProgress(job._id)[0].queryProgress);
          }
          yield websites;
        }
      }
      const options = {
        store, settings: { ...fakeProvider, searchMaxQueries: 1, searchMaxPagesPerQuery: 2 }, findBatches,
        crawl: async url => {
          const host = new URL(url).hostname;
          if (crawled.push(host) === 1) {
            const saved = await nextPageReady.promise;
            assert.equal(saved.index, 0);
            assert.equal(saved.page.websites[0].url, url);
            if (interrupted) {
              stop.abort();
              return { attempts: 0, emails: [] };
            }
          }
          return { attempts: 1, emails: [contact(`info@${host}`, url)] };
        }
      };

      await processSearchJob(job._id, { ...options, interrupt: stop.signal });
      assert.deepEqual(pages, [1, 2]);
      if (interrupted) {
        assert.equal(store.getBulkQueryProgress(job._id)[0].queryProgress.index, 0);
        const recovered = new Map();
        await recoverSearchJobs({ store, queue: (id, resumeOptions) => recovered.set(id, resumeOptions) });
        assert.deepEqual([...recovered], [[job._id, { resume: true }]]);
        await processSearchJob(job._id, { ...options, ...recovered.get(job._id) });
        assert.deepEqual(pages, [1, 2, 2]);
      }
      assert.deepEqual(crawled, interrupted ? ['company-1.test', 'company-1.test', 'company-2.test'] : ['company-1.test', 'company-2.test']);
      assert.equal(store.getJob(job._id).uniqueEmailsFound, 2);
    });
  }
});

test('bulk search cancels an in-flight provider request when the crawl reaches its target', { timeout: 3000 }, async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...furniture, targetEmails: 2, bulk: { ...furniture.bulk, planned: 1, queued: 1 } });
  const prefetchedRequest = Promise.withResolvers();
  const crawled = [];
  await processSearchJob(job._id, {
    store, settings: { ...fakeProvider, searchMaxQueries: 1, searchMaxPagesPerQuery: 2 },
    findBatches: (input, formula, options) => searchWebsiteBatches(input, formula, {
      ...options, schedule: new Map(),
      request: async (_url, { params, signal }) => {
        if (params.pageno === 1) return { data: { results: [{ url: 'https://first.test/contact' }] } };
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          prefetchedRequest.resolve(signal);
        });
      }
    }),
    crawl: async url => {
      crawled.push(url);
      await prefetchedRequest.promise;
      return { emails: ['info@first.test', 'sales@first.test'].map(email => contact(email, url)) };
    }
  });
  assert.equal((await prefetchedRequest.promise).aborted, true);
  assert.deepEqual(crawled, ['https://first.test/contact']);
  assert.equal(store.getJob(job._id).status, 'completed');
  assert.equal(store.getJob(job._id).uniqueEmailsFound, 2);
});
