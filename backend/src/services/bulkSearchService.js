import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { companyWebsiteCandidates } from './businessSiteResearch.js';
import { relevantBusinessEmail, runWithConcurrency } from './crawlerService.js';
import { isAllowedEmail } from './emailExtraction.js';
import { verificationBatchSize, verificationProvider, verificationStates, verifyStoredEmails } from './emailVerification.js';
import { buildEmailRecord, isEmailTypeAllowed } from './searchContacts.js';
import { matchesFormulaAddress } from './searchFormula.js';
import { planSearchLocations, searchLocationKey } from './searchLocations.js';
import { SearchProviderError } from './searchProviders.js';
import { isMongoConnectionError } from './store.js';
import { logger } from '../utils/logger.js';

function limitConcurrency(limit) {
  let running = 0;
  const waiting = [];
  return async operation => {
    if (running < limit) running += 1;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      return await operation();
    } finally {
      if (waiting.length) waiting.shift()();
      else running -= 1;
    }
  };
}

const crawlInWorker = limitConcurrency(config.bulkSearchWorkers);
// Search transports share a rate limit. Keep fewer discovery calls in flight than crawls.
const discoverInWorker = limitConcurrency(Math.min(4, Math.max(1,
  Math.floor(config.searchTimeoutMs / config.searchRequestIntervalMs / 2))));
const retryableProviderErrors = new Set(['PROVIDER_RATE_LIMIT', 'PROVIDER_NETWORK']);
const providerRetryLimit = 3;
const firstRetryDelayMs = 60_000;
const concurrentContactWrites = Math.min(8, config.bulkSearchWorkers);

function locationsFor(job) {
  const locations = planSearchLocations(job, job.expandLocations ? Number.MAX_SAFE_INTEGER : 1);
  if (job.state || job.city || locations.length <= 1) return locations;
  const [country, ...cities] = locations;
  const byState = Map.groupBy(cities, location => location.state);
  const groups = [...byState.values()];
  const ordered = [country];
  for (let index = 0; ordered.length < locations.length; index += 1) {
    for (const group of groups) if (group[index]) ordered.push(group[index]);
  }
  return ordered;
}

const publicUrl = value => {
  const url = URL.parse(value);
  return Boolean(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password);
};

export async function processBulkSearch(job, { store, findBatches, crawl, verify, settings, interrupt, shouldYield }) {
  const jobId = job._id;
  const [saved, completedWork, savedQueries] = await Promise.all([
    store.getBulkContacts(jobId), store.getBulkCheckpoints(jobId), store.getBulkQueryProgress(jobId)
  ]);
  if (interrupt?.aborted) return;
  const checkpoints = new Set(completedWork);
  const queryProgress = new Map(savedQueries.map(row => [row.key, row.queryProgress]));
  const previous = job.execution || {};
  if (!previous.queryCheckpoints && !savedQueries.length) {
    // Older jobs recorded visited locations and domains, without recording individual queries or cursors.
    for (const location of previous.locationsSearched || []) {
      const key = `location:${searchLocationKey(location)}`;
      if (!checkpoints.has(key)) await store.saveBulkCheckpoint(jobId, key);
      checkpoints.add(key);
    }
  }
  async function saveQuery(key, progress) {
    await store.saveBulkQueryProgress(jobId, key, progress);
    queryProgress.set(key, progress);
  }
  if (job.resumeRequestedAt) {
    for (const [key, progress] of queryProgress) {
      if (progress.requesting) await saveQuery(key, { done: true });
    }
  }
  const locations = locationsFor(job).map(location => ({ location, key: `location:${searchLocationKey(location)}` }));
  const pendingLocations = locations.filter(({ key }) => !checkpoints.has(key));
  const batches = Array.from({ length: job.bulk.planned }, (_, index) => ({
    target: Math.min(job.bulk.batchSize, job.targetEmails - index * job.bulk.batchSize), count: 0, leased: false
  }));
  const seen = new Set();
  const seenSites = new Set();
  const stop = new AbortController();
  const searchSignal = interrupt ? AbortSignal.any([stop.signal, interrupt]) : stop.signal;
  const verifyStop = new AbortController();
  const verifySignal = interrupt ? AbortSignal.any([verifyStop.signal, interrupt]) : verifyStop.signal;
  const execution = {
    provider: settings.searchProvider, generatedQueries: 0, completedQueries: 0, searchResults: 0,
    resultPages: 0, requests: 0, pages: 0, failedRequests: 0, duplicatesRemoved: 0,
    ...previous, warnings: [], logs: [], locationsSearched: [...(previous.locationsSearched || [])],
    locationsCompleted: locations.length - pendingLocations.length, moreLocations: pendingLocations.length > 0, queryCheckpoints: true
  };
  delete execution.providerRetryAt;
  delete execution.providerRetryCount;
  const verification = Object.fromEntries(verificationStates.map(state => [state, 0]));
  const unverified = [];
  let pendingIndex = 0;
  let found = saved.length;
  let checked = 0;
  let domainValidated = 0;
  let websitesProcessed = completedWork.filter(key => key.startsWith('site:')).length;
  let nextLocation = 0;
  let yieldRequested = false;
  let providerIssue;
  let providerAvailableAt = 0;
  let workerIssue;
  let verificationFailed = false;
  let verificationTask;
  let verificationDraining = false;
  let progressWrite = Promise.resolve();
  let contactWrite = Promise.resolve();
  let lastProgress = 0;
  let livePhase = 'Running parallel email batches';
  const reachedTarget = () => found >= job.targetEmails;

  function recordVerdict(verdict) {
    if (!verificationStates.includes(verdict?.status)) return;
    verification[verdict.status] += 1;
    checked += 1;
    if (verdict.domainValidated || verdict.status === 'verified') domainValidated += 1;
  }

  for (const { normalizedEmail, bulkBatch, verification: verdict } of saved) {
    seen.add(normalizedEmail);
    batches[bulkBatch].count += 1;
    if (verdict?.provider === verificationProvider && verificationStates.includes(verdict.status)) recordVerdict(verdict);
    else unverified.push(normalizedEmail);
  }

  function publish(status, phase, extra = {}) {
    lastProgress = Date.now();
    const terminal = ['completed', 'partial'].includes(status);
    const completed = batches.filter(batch => batch.count >= batch.target).length;
    const running = terminal ? 0 : batches.filter(batch => batch.leased && batch.count < batch.target).length;
    const remaining = batches.length - completed - running;
    const changes = structuredClone({
      status, phase, ...extra, uniqueEmailsFound: found, verifiedEmailsFound: verification.verified,
      totalWebsitesFound: websitesProcessed + seenSites.size,
      bulk: { ...job.bulk, completed, running, queued: terminal ? 0 : remaining, incomplete: terminal ? remaining : 0 },
      execution: { ...execution, uniqueWebsites: websitesProcessed + seenSites.size, websitesProcessed,
        verification: { ...verification, unverified: found - checked }, domainValidatedEmails: domainValidated }
    });
    const result = progressWrite.then(() => interrupt?.aborted ? undefined : store.updateJob(jobId, changes));
    progressWrite = result.catch(() => {});
    return result;
  }

  function updateProgress() {
    if (Date.now() - lastProgress >= 750) return publish('extracting', livePhase);
  }

  function log(message, type = 'info') {
    execution.logs.push({ at: new Date().toISOString(), message, type });
    if (execution.logs.length > 60) execution.logs.shift();
  }

  function startVerification() {
    if (!job.verificationRequired || verificationTask || verificationFailed || verifySignal.aborted ||
        unverified.length - pendingIndex < (verificationDraining ? 1 : verificationBatchSize)) return;
    verificationTask = (async () => {
      while (!verifySignal.aborted && unverified.length - pendingIndex >= (verificationDraining ? 1 : verificationBatchSize)) {
        const addresses = unverified.slice(pendingIndex, pendingIndex + verificationBatchSize);
        const results = verify === verifyStoredEmails ?
          await verify(store, addresses, undefined, { signal: verifySignal }) : await verify(store, addresses);
        for (const verdict of results.values()) recordVerdict(verdict);
        pendingIndex += addresses.length;
        await updateProgress();
      }
    })().catch(error => {
      verificationFailed = true;
      execution.warnings.push('Some saved addresses could not be checked automatically.');
      logger.warn({ err: error, jobId: String(jobId) }, 'Bulk search verification failed');
    }).finally(() => { verificationTask = undefined; });
  }

  function assignBatch(worker) {
    const current = batches[worker.batch];
    if (current && current.count < current.target) return worker.batch;
    if (current) current.leased = false;
    const next = batches.findIndex(batch => !batch.leased && batch.count < batch.target);
    if (next === -1) return batches.findIndex(batch => batch.count < batch.target);
    batches[next].leased = true;
    worker.batch = next;
    return next;
  }

  function saveContacts(worker, results, location) {
    const write = contactWrite.then(async () => {
      let next = 0;
      while (next < results.length && !searchSignal.aborted) {
        const index = assignBatch(worker);
        if (index < 0) break;
        const batch = batches[index];
        const limit = Math.min(concurrentContactWrites, batch.target - batch.count);
        const contacts = new Map();
        while (contacts.size < limit && next < results.length) {
          const record = buildEmailRecord(results[next++], job, location);
          const address = record.normalizedEmail;
          if (seen.has(address) || contacts.has(address)) execution.duplicatesRemoved += 1;
          else contacts.set(address, record);
        }
        // Reserve only as many writes as this batch can still accept.
        await runWithConcurrency([...contacts.values()], limit, async record => {
          if (searchSignal.aborted) return;
          if (await store.saveBulkEmail(record, jobId, index)) {
            batch.count += 1;
            found += 1;
            unverified.push(record.normalizedEmail);
          } else execution.duplicatesRemoved += 1;
          seen.add(record.normalizedEmail);
        });
        if (reachedTarget()) stop.abort();
        else if (worker.batch === index && batch.count === batch.target) assignBatch(worker);
      }
    });
    contactWrite = write.catch(() => {});
    return write;
  }

  async function searchLocation(workers, { location, key }) {
    const deadline = AbortSignal.timeout(settings.jobMaxRuntimeMs);
    const signal = AbortSignal.any([searchSignal, deadline]);
    const discoveryStop = new AbortController();
    const discoverySignal = AbortSignal.any([signal, discoveryStop.signal]);
    let sites = 0;
    let pages = 0;
    let providerFailed = false;
    execution.activeLocation = location;
    execution.locationsSearched = [...execution.locationsSearched.slice(-24), location];
    log(`Searching ${[...new Set([location.city, location.state, location.country].filter(Boolean))].join(', ')}`);
    const rememberIssue = issue => {
      providerFailed = true;
      if (Number.isFinite(issue.retryAt)) providerAvailableAt = Math.max(providerAvailableAt, issue.retryAt);
      if (!providerIssue || (retryableProviderErrors.has(providerIssue.code) && !retryableProviderErrors.has(issue.code))) {
        providerIssue = issue;
        log(issue.message, 'warning');
      }
    };
    const event = entry => {
      switch (entry.type) {
        case 'plan': execution.provider = entry.provider; execution.generatedQueries += entry.queries.length; break;
        case 'complete': execution.completedQueries += 1; break;
        case 'page': execution.searchResults += entry.resultCount; execution.resultPages += Number(Boolean(entry.providerPage)); break;
        case 'request': execution.requests += 1; break;
        case 'failure': execution.failedRequests += 1; break;
        case 'warning': if (entry.code?.startsWith('PROVIDER_')) rememberIssue(entry); break;
        default: break;
      }
    };
    const locationSettings = job.scanAll ? settings : { ...settings, searchMaxQueries: Math.min(settings.searchMaxQueries, 4) };
    const input = { ...job, ...location, expandLocations: false };
    const queryKey = (provider, item) => 'query:' + createHash('sha256').update(JSON.stringify([
      key, item.directory ? 'directory' : provider, item.source, item.providerQuery, item.directUrl
    ])).digest('hex');
    let pendingCheckpoints;
    const checkpointQuery = {
      get(provider, item) {
        const key = queryKey(provider, item);
        return pendingCheckpoints?.get(key) ?? queryProgress.get(key);
      },
      save(provider, item, progress) {
        const key = queryKey(provider, item);
        if (pendingCheckpoints) pendingCheckpoints.set(key, progress);
        else return saveQuery(key, progress);
      }
    };
    const iterator = findBatches(input, null, {
      event, signal: discoverySignal, settings: locationSettings, targetReached: reachedTarget, checkpointQuery
    })[Symbol.asyncIterator]();
    const withinBudget = () => sites < settings.searchMaxResults && pages < settings.searchMaxCrawlPages;
    const matches = (result, page) => publicUrl(result.sourceUrl) && isAllowedEmail(result.email) &&
      isEmailTypeAllowed(result.email, job.emailType || 'business') &&
      matchesFormulaAddress(result.email, null, { sourceUrl: result.sourceUrl, page, emailDomains: job.emailDomains });

    function discoverNextBatch() {
      return discoverInWorker(async () => {
        if (discoverySignal.aborted) return { done: true };
        try {
          return await iterator.next();
        } catch (error) {
          if (discoverySignal.aborted || error.code === 'SEARCH_BUDGET') return { done: true };
          if (!(error instanceof SearchProviderError)) throw error;
          rememberIssue(error);
          return { done: true };
        }
      });
    }

    async function crawlSite(worker, candidate) {
      const host = new URL(candidate.url).hostname.replace(/^www\./, '').replace(/\.$/, '');
      const siteKey = `site:${host}`;
      if (checkpoints.has(siteKey) || seenSites.has(siteKey)) return;
      seenSites.add(siteKey);
      sites += 1;
      let reportedContacts = false;
      const saveCrawlContacts = contacts => saveContacts(worker, contacts.filter(entry => matches(entry)), candidate.location || location);
      try {
        const result = await crawlInWorker(() => {
          if (signal.aborted) return;
          return crawl(candidate.url, {
            signal, allowUrl: publicUrl, businessResearch: true,
            reservePage: () => {
              if (signal.aborted || pages >= settings.searchMaxCrawlPages) return false;
              pages += 1;
              execution.pages += 1;
              return true;
            },
            acceptContact: (entry, page, publishedLink) => matches(entry, page) && relevantBusinessEmail(entry.email,
              entry.sourceUrl, { page, publishedLink, official: candidate.official, explicitDomain: Boolean(job.emailDomains?.length) }),
            onPageContacts: async contacts => {
              reportedContacts = true;
              await saveCrawlContacts(contacts);
              startVerification();
              await updateProgress();
            }
          });
        });
        if (!result) return;
        execution.duplicatesRemoved += result.duplicates || 0;
        execution.failedRequests += result.failures ?? Number(Boolean(result.failed));
        if (!reportedContacts) await saveCrawlContacts(result.emails);
        if (!signal.aborted || (reachedTarget() && result.attempts !== 0)) {
          await store.saveBulkCheckpoint(jobId, siteKey);
          checkpoints.add(siteKey);
          seenSites.delete(siteKey);
          websitesProcessed += 1;
        }
        if (result.attempts !== 0) await store.recordCrawl(jobId, {
          emailCount: result.extracted ?? result.emails.length, uniqueEmailsFound: found, failed: Boolean(result.failed)
        });
        startVerification();
        await updateProgress();
      } finally {
        seenSites.delete(siteKey);
      }
    }

    let prefetchedBatch;
    let yieldedLocation = false;
    const savePrefetch = async () => {
      for (const [key, progress] of pendingCheckpoints) await saveQuery(key, progress);
      pendingCheckpoints = undefined;
    };
    try {
      while (!signal.aborted && withinBudget()) {
        const chunk = await (prefetchedBatch ?? discoverNextBatch());
        if (signal.aborted) break;
        if (prefetchedBatch) {
          prefetchedBatch = undefined;
          // The previous batch has finished crawling, so its query can now advance.
          await savePrefetch();
          if (chunk.error) throw chunk.error;
        }
        if (chunk.done || signal.aborted) break;
        const candidates = companyWebsiteCandidates(chunk.value);
        const remaining = Math.min(job.targetEmails - found, settings.searchMaxResults - sites, settings.searchMaxCrawlPages - pages);
        if (candidates.length && candidates.length < remaining && !yieldRequested && !shouldYield()) {
          pendingCheckpoints = new Map();
          prefetchedBatch = discoverNextBatch().catch(error => ({ error }));
        }
        const sitesBeforeBatch = sites;
        let nextSite = 0;
        await runWithConcurrency(workers.slice(0, candidates.length), workers.length, async worker => {
          while (nextSite < candidates.length && !signal.aborted && withinBudget()) {
            await crawlSite(worker, candidates[nextSite++]);
          }
        });
        if (!signal.aborted && withinBudget() && sites > sitesBeforeBatch && (yieldRequested || shouldYield())) {
          if (prefetchedBatch) {
            const next = await prefetchedBatch;
            if (signal.aborted) break;
            if (next.error) throw next.error;
            await savePrefetch();
          }
          // Each finished site is checkpointed. Keep the location open for the remaining result pages.
          yieldedLocation = true;
          yieldRequested = true;
          break;
        }
      }
    } finally {
      discoveryStop.abort();
      await iterator.return?.();
    }
    if (!signal.aborted && !providerFailed && !yieldedLocation) {
      await store.saveBulkCheckpoint(jobId, key);
      execution.locationsCompleted += 1;
    }
    await updateProgress();
  }

  async function runWorker(workers) {
    try {
      while (!searchSignal.aborted && !providerIssue && !yieldRequested && nextLocation < pendingLocations.length) {
        const work = pendingLocations[nextLocation++];
        await searchLocation(workers, work);
        if (nextLocation < pendingLocations.length && shouldYield()) yieldRequested = true;
      }
    } catch (error) {
      workerIssue ||= error;
      stop.abort();
    } finally {
      for (const worker of workers) {
        if (worker.batch !== undefined) batches[worker.batch].leased = false;
      }
    }
  }

  const laneCount = reachedTarget() ? 0 : settings.bulkSearchWorkers;
  const groupCount = Math.min(laneCount, pendingLocations.length);
  const groups = Array.from({ length: groupCount }, () => []);
  for (let index = 0; groupCount && index < laneCount; index += 1) {
    const worker = {};
    assignBatch(worker);
    groups[index % groupCount].push(worker);
  }
  await publish('searching', 'Preparing parallel email batches', {
    startedAt: job.startedAt || new Date(), error: null, errorCode: null, ...(job.resumeRequestedAt && { resumeRequestedAt: null })
  });
  if (!reachedTarget() && !searchSignal.aborted) {
    startVerification();
    await Promise.all(groups.map(runWorker));
  }
  verificationDraining = true;
  if (job.verificationRequired && unverified.length > pendingIndex && !verificationFailed) {
    livePhase = 'Checking saved addresses';
    await publish('extracting', livePhase);
  }
  const verificationTimeout = setTimeout(() => verifyStop.abort(), 30_000);
  try {
    startVerification();
    while (verificationTask) {
      await verificationTask;
      startVerification();
    }
  } finally {
    clearTimeout(verificationTimeout);
  }

  if (interrupt?.aborted) return;
  if (isMongoConnectionError(workerIssue)) throw workerIssue;

  const complete = reachedTarget();
  if (workerIssue) logger.error({ err: workerIssue, jobId: String(jobId) }, 'Bulk search worker failed');
  execution.moreLocations = !complete && execution.locationsCompleted < locations.length;
  if (yieldRequested && execution.moreLocations && !workerIssue && !providerIssue) {
    await publish('queued', 'Progress saved. Another search is waiting', { completedAt: null, error: null, errorCode: null });
    return true;
  }
  const madeProgress = found > saved.length || execution.locationsCompleted > locations.length - pendingLocations.length;
  const retryCount = (madeProgress ? 0 : previous.providerRetryCount || 0) + 1;
  if (execution.moreLocations && !workerIssue && retryableProviderErrors.has(providerIssue?.code) && retryCount <= providerRetryLimit) {
    const retryAt = Math.max(providerAvailableAt, Date.now() + firstRetryDelayMs * 2 ** (retryCount - 1));
    execution.providerRetryCount = retryCount;
    execution.providerRetryAt = retryAt;
    log('Saved results. The search will retry automatically after the provider cooldown.');
    await publish('queued', 'Search provider cooling down. Automatic retry scheduled', { completedAt: null, error: null, errorCode: null });
    return { notBefore: retryAt };
  }
  const phase = complete ? 'New email target reached' : providerIssue ? 'Search provider paused. Results saved' :
    execution.moreLocations ? 'Search paused. Results saved' : 'Available sources exhausted';
  await publish(complete ? 'completed' : 'partial', phase, {
    completedAt: new Date(), error: complete ? null : providerIssue?.message || (workerIssue ? 'The search was interrupted. Continue to retry unfinished locations.' : null),
    errorCode: complete ? null : providerIssue?.code || null
  });
}
