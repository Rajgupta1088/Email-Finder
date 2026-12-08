import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { config } from '../src/config.js';
import { bulkSearchPlan } from '../src/services/bulkSearchPlan.js';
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
  assert.equal(peak, 4);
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

test('reopening SQLite preserves bulk memberships and crawl checkpoints for continuation', async () => {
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
    assert.equal(store.requeuePartialJob(job._id), true);
    await processSearchJob(job._id, {
      store, settings, verify, resume: true,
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

test('resume crawls a cached result page and fetches the next page without requesting the cached page again', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(furniture);
  const stop = new AbortController();
  const pages = [];
  const findBatches = (input, formula, options) => searchWebsiteBatches(input, formula, { ...options, schedule: new Map(),
    request: async (_url, { params }) => {
      pages.push(params.pageno);
      return { data: { results: [{ url: `https://company-${params.pageno}.test/contact` }] } };
    } });
  const options = { store, settings: { ...fakeProvider, searchMaxQueries: 1, searchMaxPagesPerQuery: 2 }, findBatches };
  await processSearchJob(job._id, { ...options, interrupt: stop.signal,
    crawl: async () => {
      stop.abort();
      return { attempts: 0, emails: [] };
    } });
  assert.deepEqual(pages, [1]);
  assert.equal(store.requestBulkResume(store.getJob(job._id), 'Resume requested'), true);
  await processSearchJob(job._id, { ...options, resume: true,
    crawl: async url => ({ attempts: 1, emails: [contact(`info@${new URL(url).hostname}`, url)] }) });
  assert.deepEqual(pages, [1, 2]);
  assert.equal(store.getJob(job._id).uniqueEmailsFound, 2);
});
