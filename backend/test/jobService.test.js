import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';
import { processSearchJob, recoverSearchJobs, startSearchQueue, stopSearchQueue } from '../src/services/jobService.js';
import { config } from '../src/config.js';
import { createSqliteStore } from '../src/services/sqliteStore.js';
import { connectDatabase, disconnectDatabase, getStore } from '../src/services/store.js';
import { verificationProvider, verifyStoredEmails } from '../src/services/emailVerification.js';
import { bulkSearchPlan } from '../src/services/bulkSearchPlan.js';

const input = { category: 'Logistics', country: 'India', city: '', query: 'Logistics, India', targetEmails: 100, emailType: 'business' };
const firstSite = 'https://one.test/';
const addresses = (sourceUrl, count, prefix) => Array.from({ length: count }, (_, index) => ({
  email: `${prefix}${index}@business.test`, sourceUrl
}));

test('queue recovery starts fresh requests and newer interrupted jobs before older searches', async () => {
  const jobs = [
    { _id: 'old', status: 'searching', createdAt: '2026-12-01', startedAt: '2026-12-01', updatedAt: '2026-12-13' },
    { _id: 'resumed', status: 'queued', startedAt: '2026-12-01', resumeRequestedAt: '2026-12-12' },
    { _id: 'recent', status: 'extracting', createdAt: '2026-12-11', startedAt: '2026-12-11', updatedAt: '2026-12-12' },
    { _id: 'new', status: 'queued', startedAt: null }
  ];
  const recovered = [];
  await recoverSearchJobs({ store: { getRecoveryJobs: () => jobs }, queue: id => recovered.push(id) });
  assert.deepEqual(recovered, ['resumed', 'new', 'recent', 'old']);
});

test('regular and bulk jobs resume after a MongoDB interruption without losing saved emails', async t => {
  for (const bulk of [false, true]) {
    await t.test(bulk ? 'bulk search' : 'regular search', async t => {
      const store = createSqliteStore(DatabaseSync, ':memory:');
      t.after(() => store.close());
      const job = store.createJob({ ...input, mode: 'category', targetEmails: 2,
        ...(bulk && { bulk: bulkSearchPlan(2), targetBasis: 'published' }) });
      const saveMethod = bulk ? 'saveBulkEmail' : 'saveEmail';
      const connectionLost = new mongoose.mongo.MongoNetworkError('Connection interrupted');
      let saved = 0;
      const unavailableStore = { ...store, [saveMethod](...args) {
        if (saved++ > 0) throw connectionLost;
        return store[saveMethod](...args);
      } };
      const options = {
        settings: { ...config, bulkSearchWorkers: 1 },
        findBatches: async function* () { yield [{ url: firstSite }]; },
        crawl: async url => ({ emails: addresses(url, 2, 'contact'), failed: false })
      };

      await assert.rejects(processSearchJob(job._id, { store: unavailableStore, ...options }), connectionLost);
      assert.deepEqual(store.exportEmails({ searchJobId: job._id }), ['contact0@business.test']);
      const recovered = new Map();
      await recoverSearchJobs({ store, includePartial: false, queue: (id, options) => recovered.set(id, options) });
      assert.deepEqual([...recovered], [[job._id, { resume: true }]]);

      await processSearchJob(job._id, { store, ...options, ...recovered.get(job._id) });
      assert.equal(store.getJob(job._id).status, 'completed');
      assert.deepEqual(store.exportEmails({ searchJobId: job._id }).sort(), ['contact0@business.test', 'contact1@business.test']);
    });
  }
});

test('selected websites use the crawler and verifier without provider credentials', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const selected = 'https://selected-business.test/contact';
  const other = 'https://unselected-business.test/contact';
  const job = store.createJob({ ...input, mode: 'websites', websiteUrls: [selected], country: '',
    targetEmails: 1, verificationRequired: true });
  const email = 'info@selected-business.test';
  await processSearchJob(job._id, {
    store, settings: { ...config, searchProvider: 'brave', braveSearchApiKey: '' },
    crawl: async (url, options) => {
      assert.equal(url, selected);
      assert.equal(options.allowUrl(other), false);
      return { failed: false, emails: [{ email, sourceUrl: selected }, { email: 'info@unselected-business.test', sourceUrl: other }] };
    },
    verify: async (_, candidates) => {
      assert.deepEqual(candidates, [email]);
      return new Map([[email, { status: 'verified', domainValidated: true }]]);
    }
  });
  const finished = store.getJob(job._id);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.execution.provider, 'websites');
  assert.equal(finished.execution.requests, 0);
  assert.equal(finished.verifiedEmailsFound, 1);
  const { emails } = store.listEmails({ page: 1, limit: 10, searchJobId: job._id });
  assert.equal(emails[0].sourceUrl, selected);
});

test('search continues after 14 matches and stops at exactly 100 saved addresses', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(input);
  const crawled = [];
  async function* findBatches() {
    yield [{ url: firstSite }];
    assert.equal(store.getJob(job._id).uniqueEmailsFound, 14);
    assert.equal(store.getJob(job._id).status, 'searching');
    yield [{ url: 'https://www.one.test/contact' }, { url: 'https://two.test/' }, { url: 'https://three.test/' }];
    assert.fail('The job fetched another batch after reaching the target');
  }
  const crawl = async url => {
    crawled.push(url);
    if (url === firstSite) return { emails: addresses(url, 14, 'first'), failed: false };
    return { emails: [
      ...addresses(url, 14, 'FIRST'), { email: 'personal@gmail.com', sourceUrl: url }, ...addresses(url, 90, 'more')
    ], failed: false };
  };
  await processSearchJob(job._id, { store, findBatches, crawl });
  assert.equal(store.getJob(job._id).status, 'completed');
  assert.equal(store.getJob(job._id).uniqueEmailsFound, 100);
  assert.equal(store.listEmails({ searchJobId: job._id, page: 1, limit: 100 }).total, 100);
  assert.ok(!crawled.includes('https://www.one.test/contact'));
});

test('exhausting the sources preserves 14 saved emails as a partial result', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(input);
  async function* findBatches() { yield [{ url: firstSite }]; }
  const crawl = async url => ({ emails: addresses(url, 14, 'first'), failed: false });
  await processSearchJob(job._id, { store, findBatches, crawl });
  const result = store.getJob(job._id);
  assert.equal(result.status, 'partial');
  assert.equal(result.progress.phase, 'Available sources exhausted');
  assert.equal(result.uniqueEmailsFound, 14);
});

test('shutdown cancels standard search work and preserves it for startup recovery', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...input, mode: 'category', expandLocations: true });
  const completedLocation = { country: 'India', state: 'Maharashtra', city: 'Mumbai' };
  const interruptedLocation = { country: 'India', state: 'Maharashtra', city: 'Pune' };
  const controller = new AbortController();
  async function* findBatches(_job, _formula, { event }) {
    await event({ type: 'location', location: completedLocation });
    yield [{ url: firstSite }];
    await event({ type: 'location', location: interruptedLocation });
    yield [{ url: 'https://two.test/' }];
  }
  await processSearchJob(job._id, {
    store, findBatches, interrupt: controller.signal,
    crawl: async (url, { signal }) => {
      if (url === firstSite) return { emails: addresses(url, 1, 'saved'), failed: false };
      controller.abort();
      signal.throwIfAborted();
    }
  });
  assert.equal(store.getJob(job._id).status, 'extracting');
  assert.deepEqual(store.exportEmails({ searchJobId: job._id }), ['saved0@business.test']);
  const recovered = [];
  await recoverSearchJobs({ store, queue: (id, options) => recovered.push([id, options]) });
  assert.deepEqual(recovered, [[job._id, { resume: true }]]);
  await processSearchJob(job._id, {
    store, ...recovered[0][1],
    findBatches: async function* (_job, _formula, { event, previousLocations }) {
      assert.deepEqual(previousLocations, [completedLocation]);
      await event({ type: 'location', location: interruptedLocation });
      yield [{ url: 'https://two.test/' }];
    },
    crawl: async url => ({ emails: addresses(url, 99, 'new'), failed: false })
  });
  assert.equal(store.getJob(job._id).status, 'completed');
  assert.equal(store.getJob(job._id).uniqueEmailsFound, 100);
});

test('startup requeues partial Auto Finder jobs below target with work remaining', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const category = { ...input, mode: 'category', expandLocations: true };
  const job = store.createJob(category);
  const exhausted = store.createJob(category);
  const reached = store.createJob(category);
  const unsupported = store.createJob(category);

  for (const [entry, changes] of [
    [job, { uniqueEmailsFound: 14 }],
    [exhausted, { execution: { moreLocations: false } }],
    [reached, { uniqueEmailsFound: category.targetEmails }],
    [unsupported, { errorCode: 'UNSUPPORTED_QUERY' }]
  ]) {
    store.updateJob(entry._id, { status: 'partial', phase: 'Results saved', execution: { moreLocations: true }, ...changes });
  }

  const recovered = [];
  await recoverSearchJobs({ store, queue: (id, options) => recovered.push([id, options]) });
  assert.deepEqual(recovered, [[job._id, { resume: true }]]);
  assert.equal(store.getJob(job._id).status, 'queued');
  assert.equal(store.getJob(job._id).uniqueEmailsFound, 14);
});

test('the running queue recovers saved progress at startup and picks up later jobs without an enqueue call', { timeout: 5_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'finder-recovery-'));
  const databaseFile = join(directory, 'searches.sqlite');
  const previous = { databaseFile: config.databaseFile, mongoUri: config.mongoUri };
  Object.assign(config, { databaseFile, mongoUri: '' });
  t.after(async () => {
    await stopSearchQueue();
    await disconnectDatabase();
    Object.assign(config, previous);
    await rm(databaseFile, { force: true });
    await rmdir(directory);
  });

  function saveOneResult(store, job, email) {
    store.saveEmail({ ...input, email, normalizedEmail: email, sourceUrl: firstSite }, job._id);
  }

  await connectDatabase();
  const beforeRestart = getStore();
  const interrupted = beforeRestart.createJob({ ...input, mode: 'category', targetEmails: 1 });
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  beforeRestart.updateJob(interrupted._id, { status: 'extracting', phase: 'Scanning', startedAt });
  saveOneResult(beforeRestart, interrupted, 'interrupted@business.test');
  await disconnectDatabase();

  await connectDatabase();
  const store = getStore();
  async function waitForCompletion(id) {
    let job = store.getJob(id);
    while (job.status !== 'completed') {
      await delay(10, undefined, { signal: t.signal });
      job = store.getJob(id);
    }
    return job;
  }

  startSearchQueue({ recoveryIntervalMs: 20 });
  const resumed = await waitForCompletion(interrupted._id);
  assert.equal(resumed.startedAt, startedAt);
  assert.deepEqual(store.exportEmails({ searchJobId: interrupted._id }), ['interrupted@business.test']);

  const paused = store.createJob({ ...input, mode: 'category', expandLocations: true });
  store.updateJob(paused._id, { status: 'partial', phase: 'Results saved', execution: { moreLocations: true } });
  const queued = store.createJob({ ...input, mode: 'category', targetEmails: 1 });
  saveOneResult(store, queued, 'queued@business.test');
  assert.equal((await waitForCompletion(queued._id)).uniqueEmailsFound, 1);
  assert.equal(store.getJob(paused._id).status, 'partial');
});

test('resuming a job counts previously saved results toward the target', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob(input);
  const startedAt = new Date().toISOString();
  store.updateJob(job._id, { status: 'extracting', phase: 'Scanning', startedAt });
  for (const { email, sourceUrl } of addresses(firstSite, 14, 'first')) {
    store.saveEmail({ ...input, email, normalizedEmail: email, sourceUrl }, job._id);
  }
  const finished = store.createJob(input);
  store.updateJob(finished._id, { status: 'partial', phase: 'Available sources exhausted' });
  const removed = store.createJob(input);
  store.removeJob(removed._id);
  const queued = new Map();
  await recoverSearchJobs({ store, queue: (id, options) => queued.set(id, options) });
  assert.deepEqual([...queued], [[job._id, { resume: true }]]);
  async function* findBatches() { yield [{ url: firstSite }]; }
  const crawl = async url => ({ emails: addresses(url, 100, 'new'), failed: false });
  await processSearchJob(job._id, { store, findBatches, crawl, ...queued.get(job._id) });
  const result = store.getJob(job._id);
  assert.equal(result.status, 'completed');
  assert.equal(result.startedAt, startedAt);
  const saved = store.exportEmails({ searchJobId: job._id });
  assert.equal(saved.length, 100);
  assert.equal(saved.filter(email => email.startsWith('first')).length, 14);
});

test('verified targets count general contact addresses and exports exclude invalid ones', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...input, verificationRequired: true, targetEmails: 2 });
  async function* findBatches() {
    yield [{ url: 'https://invalid.test/' }, { url: 'https://verified-one.test/' }];
    assert.equal(store.getJob(job._id).verifiedEmailsFound, 1);
    yield [{ url: 'https://verified-two.test/' }];
    assert.fail('Search fetched more sites after reaching two verified addresses');
  }
  const crawl = async url => {
    const host = new URL(url).hostname;
    const mailboxes = host === 'verified-two.test' ? ['sales', 'support'] : ['info'];
    return { failed: false, emails: mailboxes.map(mailbox => ({ email: `${mailbox}@${host}`, sourceUrl: url })) };
  };
  let providerCalls = 0;
  const verify = (database, emails) => verifyStoredEmails(database, emails, async pending => {
    providerCalls += 1;
    return pending.map(address => ({ address, verification: {
      status: address.includes('invalid.test') ? 'invalid' : 'verified',
      provider: verificationProvider, checkedAt: new Date().toISOString()
    } }));
  });
  await processSearchJob(job._id, { store, findBatches, crawl, verify });
  const result = store.getJob(job._id);
  assert.equal(result.status, 'completed');
  assert.equal(result.uniqueEmailsFound, 3);
  assert.equal(result.verifiedEmailsFound, 2);
  const verified = store.exportEmails({ searchJobId: job._id, verificationStatus: 'verified' });
  assert.deepEqual(verified, ['info@verified-one.test', 'sales@verified-two.test']);
  assert.equal(store.listEmails({ searchJobId: job._id, verificationStatus: 'invalid', page: 1, limit: 50 }).total, 1);
  assert.equal(store.listEmails({ searchJobId: job._id, verificationStatus: 'unverified', page: 1, limit: 50 }).total, 0);
  await verify(store, verified);
  assert.equal(providerCalls, 2);
});

test('inconclusive SMTP replies retain candidates without completing the verified target', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...input, verificationRequired: true, targetEmails: 1 });
  async function* findBatches() { yield [{ url: firstSite }]; }
  const crawl = async url => ({ failed: false, emails: addresses(url, 1, 'first') });
  const verify = (database, emails) => verifyStoredEmails(database, emails, async pending => pending.map(address => ({
    address, verification: { status: 'unknown', provider: verificationProvider, checkedAt: new Date().toISOString() }
  })));
  await processSearchJob(job._id, { store, findBatches, crawl, verify });
  const result = store.getJob(job._id);
  assert.equal(result.status, 'partial');
  assert.equal(result.uniqueEmailsFound, 1);
  assert.equal(result.verifiedEmailsFound, 0);
  assert.equal(store.listEmails({ searchJobId: job._id, verificationStatus: 'unknown', page: 1, limit: 50 }).total, 1);
});

test('Auto Finder counts distinct published addresses and optionally scans past the target', async t => {
  for (const scanAll of [false, true]) {
    await t.test(scanAll ? 'scan all available results' : 'stop at the email target', async sub => {
      const store = createSqliteStore(DatabaseSync, ':memory:');
      sub.after(() => store.close());
      const job = store.createJob({ ...input, mode: 'category', targetBasis: 'published', scanAll,
        verificationRequired: true, targetEmails: 2 });
      const more = 'https://second.test/contact';
      async function* findBatches() {
        yield [{ url: firstSite }];
        assert.equal(scanAll, true, 'A target-limited job should stop before the next batch');
        yield [{ url: more }];
      }
      const crawl = async url => ({ failed: false, emails: url === firstSite ? [
        ...addresses(url, 2, 'first'), ...addresses(url, 1, 'FIRST')
      ] : addresses(url, 1, 'second') });
      const verify = (database, emails) => verifyStoredEmails(database, emails, async pending => pending.map(address => ({
        address, verification: { status: 'unknown', provider: verificationProvider, checkedAt: new Date().toISOString() }
      })));
      await processSearchJob(job._id, { store, findBatches, crawl, verify });
      const result = store.getJob(job._id);
      const count = scanAll ? 3 : 2;
      assert.equal(result.status, 'completed');
      assert.equal(result.uniqueEmailsFound, count);
      assert.equal(result.verifiedEmailsFound, 0);
      assert.equal(result.execution.duplicatesRemoved, 1);
      assert.equal(store.exportEmails({ searchJobId: job._id }).length, count);
      assert.equal(store.listEmails({ searchJobId: job._id, verificationStatus: 'unknown', page: 1, limit: 50 }).total, count);
      assert.equal(result.progress.phase, scanAll ? 'Email target reached. Available sources exhausted' : 'Email target reached');
    });
  }
});

test('Auto Finder crawls new sources while earlier mailbox checks are running', { timeout: 3000 }, async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...input, mode: 'category', targetBasis: 'published', scanAll: true,
    webResearch: true, verificationRequired: true, targetEmails: 2 });
  const secondSite = 'https://two.test/';
  const { promise: secondCrawled, resolve: finishSecondCrawl } = Promise.withResolvers();
  let firstCheckStarted = false;
  async function* findBatches() {
    yield [{ url: firstSite }, { url: 'https://www.one.test/contact?utm_source=search&page=india' }, { url: 'https://justdial.com/directory' }];
    yield [{ url: secondSite }];
  }
  const visited = [];
  const crawl = async (url, options) => {
    assert.equal(options.businessResearch, true);
    visited.push(url);
    if (url === secondSite) {
      assert.equal(firstCheckStarted, true);
      finishSecondCrawl();
    }
    const email = `info@${new URL(url).hostname.replace(/^www\./, '')}`;
    return { failed: false, emails: [{ email, sourceUrl: url }] };
  };
  const verify = async (_store, emails) => {
    if (emails.includes('info@one.test')) {
      firstCheckStarted = true;
      await secondCrawled;
    }
    return new Map(emails.map(email => [email, { status: 'verified' }]));
  };
  await processSearchJob(job._id, { store, findBatches, crawl, verify });
  assert.deepEqual(visited, ['https://www.one.test/contact?page=india', secondSite]);
  assert.equal(store.getJob(job._id).verifiedEmailsFound, 2);
  assert.equal(store.getJob(job._id).status, 'completed');
});

test('formula jobs only crawl allowed sites and verify matching email domains', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...input, mode: 'formula', country: '', city: 'Belleville', emailType: 'gmail',
    query: 'care in [Belleville] "gmail.com" -org -edu -gov', verificationRequired: true, targetEmails: 1 });
  async function* findBatches(savedJob, formula) {
    assert.equal(savedJob.country, '');
    assert.deepEqual(formula.emailDomains, ['gmail.com']);
    yield [{ url: 'https://nonprofit.org/' }, { url: 'https://school.edu.au/' }, { url: 'https://care.test/' }];
  }
  const crawl = async website => {
    assert.equal(website, 'https://care.test/');
    return { failed: false, emails: [
      { email: 'contact@yahoo.com', sourceUrl: website },
      { email: 'redirected@gmail.com', sourceUrl: 'https://office.gov/' },
      { email: 'contact@gmail.com', sourceUrl: website }
    ] };
  };
  const verify = (database, emails) => verifyStoredEmails(database, emails, async pending => pending.map(address => ({
    address, verification: { status: 'verified', provider: verificationProvider, checkedAt: new Date().toISOString() }
  })));
  await processSearchJob(job._id, { store, findBatches, crawl, verify });
  assert.equal(store.getJob(job._id).status, 'completed');
  assert.equal(store.getJob(job._id).progress.websitesCrawled, 1);
  assert.deepEqual(store.exportEmails({ searchJobId: job._id, verificationStatus: 'verified' }), ['contact@gmail.com']);
  assert.equal(store.listJobs({ page: 1, limit: 10, search: 'gmail.com' }).total, 1);
});
