import mongoose from 'mongoose';
import { setTimeout as delay } from 'node:timers/promises';
import { config } from '../config.js';
import { crawlWebsite, relevantBusinessEmail, runWithConcurrency } from './crawlerService.js';
import { searchWebsiteBatches } from './searchService.js';
import { getStore, isMongoConnectionError } from './store.js';
import { activeJobStatuses, canResumeSearch } from './jobStatus.js';
import { searchLocationKey } from './searchLocations.js';
import { logger } from '../utils/logger.js';
import { verificationBatchSize, verificationStates, verifyStoredEmails } from './emailVerification.js';
import { formulaContactPaths, matchesFormulaSite, matchesFormulaAddress, parseSearchFormula } from './searchFormula.js';

import { isAllowedEmail } from './emailExtraction.js';
import { companyWebsiteCandidates } from './businessSiteResearch.js';
import { buildEmailRecord, isEmailTypeAllowed } from './searchContacts.js';
import { processBulkSearch } from './bulkSearchService.js';
import { getUserExaKey } from './auth.js';
import { verificationStore } from './ownership.js';

const activeSearches = new Set();
const pendingSearches = [];
const runningControllers = new Map();
const runningWork = new Set();
const cooldowns = new Map();
let acceptingSearches = !config.onRender;
let searchRecovery;

export async function processSearchJob(jobId, {
  store = getStore(), findBatches = searchWebsiteBatches, crawl = crawlWebsite, resume = false,
  verify = verifyStoredEmails, settings = config, interrupt, shouldYield = () => false
} = {}) {
  const job = await store.getJob(jobId);
  if (interrupt?.aborted || !job || (resume && !activeJobStatuses.includes(job.status) && !job.resumeRequestedAt)) return;
  if (job.ownerId) {
    try {
      settings = { ...settings, searchProvider: 'exa', personalExaKey: await getUserExaKey(job.ownerId) };
    } catch (error) {
      if (!['EXA_KEY_REQUIRED', 'EXA_KEY_STORAGE_UNAVAILABLE'].includes(error.code)) throw error;
      if (!interrupt?.aborted) await store.updateJob(jobId, { status: 'failed', phase: 'Exa key required',
        error: error.message, errorCode: error.code, completedAt: new Date() });
      return;
    }
  }
  const ownership = { ownerId: job.ownerId, ownerName: job.ownerName };
  const underlying = store;
  store = { ...underlying, ...verificationStore(underlying, job.ownerId ?? null),
    saveEmail: (email, id) => underlying.saveEmail({ ...email, ...ownership }, id),
    saveBulkEmail: (email, id, batch) => underlying.saveBulkEmail({ ...email, ...ownership }, id, batch) };
  if (job.bulk) return processBulkSearch(job, { store, findBatches, crawl, verify, settings, interrupt, shouldYield });
  const startedAt = Date.now();
  const timeout = AbortSignal.timeout(settings.jobMaxRuntimeMs);
  const signal = interrupt ? AbortSignal.any([timeout, interrupt]) : timeout;
  const verificationRequired = job.verificationRequired === true;
  const verifiedTarget = verificationRequired && job.targetBasis !== 'published';
  const businessResearch = job.mode === 'category' && job.webResearch === true;
  const backgroundVerification = businessResearch && verificationRequired && !verifiedTarget;
  const scanAll = job.scanAll === true;
  const continuous = job.mode === 'category' && job.expandLocations === true;
  const stopAtTarget = continuous || !scanAll;
  const domains = new Set();
  const seeds = new Set();
  const pages = new Set();
  const pagesByHost = new Map();
  const processedHosts = new Set();
  const jobEmails = new Set(resume ? await store.exportEmails({ searchJobId: jobId }) : []);
  const pendingEmails = new Set();
  const verifiedEmails = new Set(resume && verificationRequired ? await store.exportEmails({ searchJobId: jobId, verificationStatus: 'verified' }) : []);
  const checked = new Map();
  const previousExecution = resume ? job.execution : undefined;
  const attemptedLocations = previousExecution?.locationsSearched || [];
  const interruptedLocation = job.status !== 'queued' && previousExecution?.activeLocation;
  const previousLocations = continuous && interruptedLocation ?
    attemptedLocations.filter(location => searchLocationKey(location) !== searchLocationKey(interruptedLocation)) : attemptedLocations;
  const searchedLocations = new Set(previousLocations.map(searchLocationKey));
  const execution = {
    provider: job.mode === 'google' ? job.googleProvider || 'google' : settings.searchProvider, generatedQueries: 0, completedQueries: 0, searchResults: 0, resultPages: 0,
    uniqueWebsites: 0, websitesProcessed: 0, emailsExtracted: 0, duplicatesRemoved: 0, failedRequests: 0,
    requests: 0, pages: 0, strategy: null, logs: previousExecution?.logs?.slice(-60) || [], queries: [], warnings: [],
    locationsSearched: [...previousLocations], activeLocation: previousExecution?.activeLocation || previousLocations.at(-1),
    ...(continuous && { round: (previousExecution?.round || 0) + 1 })
  };
  let budgetReason;
  let providerUnavailable;
  let plannedLocations = [];
  let additionalLocations = false;
  let sourceIncomplete = false;
  let status = 'searching';
  let phase = 'Finding public business websites';
  let progressWrite = Promise.resolve();
  let verificationWork = Promise.resolve();
  let pendingVerification = 0;
  let verificationFailed = false;
  const targetReached = () => (verifiedTarget ? verifiedEmails.size : jobEmails.size) >= job.targetEmails;
  const shouldStopDiscovery = () => stopAtTarget && (verifiedTarget ? targetReached() :
    jobEmails.size + pendingEmails.size >= job.targetEmails);
  const log = (message, type = 'info') => {
    execution.logs.push({ at: new Date().toISOString(), message, type });
    if (execution.logs.length > 80) execution.logs.shift();
  };
  function flush(changes = {}) {
    const verification = Object.fromEntries(verificationStates.map(state => [state, 0]));
    let domainValidatedEmails = 0;
    for (const verdict of checked.values()) {
      verification[verdict.status] += 1;
      if (verdict.domainValidated === true || verdict.status === 'verified') domainValidatedEmails += 1;
    }
    verification.unverified = Math.max(0, jobEmails.size - checked.size);
    const update = structuredClone({
      status, phase, totalWebsitesFound: domains.size, uniqueEmailsFound: jobEmails.size,
      ...(verificationRequired ? { verifiedEmailsFound: verifiedEmails.size } : {}),
      execution: { ...execution, verification, domainValidatedEmails, uniqueBusinessEmails: jobEmails.size, remaining: {
        queries: Math.max(0, settings.searchMaxQueries - execution.completedQueries),
        providerRequests: Math.max(0, settings.searchMaxRequests - execution.requests),
        websites: Math.max(0, settings.searchMaxResults - domains.size),
        crawlPages: Math.max(0, settings.searchMaxCrawlPages - execution.pages),
        timeMs: Math.max(0, settings.jobMaxRuntimeMs - (Date.now() - startedAt))
      } },
      ...changes
    });
    const write = progressWrite.then(() => interrupt?.aborted ? undefined : store.updateJob(jobId, update));
    progressWrite = write.catch(() => {});
    return write;
  }
  async function event(entry) {
    switch (entry.type) {
      case 'plan':
        execution.provider = entry.googleProvider || entry.provider;
        execution.queries = entry.queries.map(({ strategy, query, providerQuery }) => ({ strategy, query, providerQuery }));
        execution.generatedQueries = entry.queries.length;
        execution.warnings = entry.warnings;
        plannedLocations = entry.locations || [];
        additionalLocations = entry.moreLocations === true;
        execution.moreLocations = additionalLocations || plannedLocations.length > 0;
        break;
      case 'location': {
        const label = [...new Set([entry.location.city, entry.location.state, entry.location.country].filter(Boolean))].join(', ');
        execution.activeLocation = entry.location;
        const key = searchLocationKey(entry.location);
        if (!searchedLocations.has(key)) {
          searchedLocations.add(key);
          execution.locationsSearched.push(entry.location);
        }
        phase = entry.expanded ? `Expanding search to ${label}` : `Searching ${label}`;
        log(phase);
        break;
      }
      case 'query':
        execution.strategy = entry.item.strategy;
        phase = entry.item.source === 'overture' ? 'Finding company websites in Overture Places' :
          entry.item.source === 'face' ? 'Finding company websites in the FACE fintech directory' :
          job.mode === 'websites' ? 'Preparing selected company websites' :
          execution.provider === 'google' ? 'Searching Google for public business websites' : 'Searching public business sources';
        if (!entry.item.directory && job.webResearch && execution.provider === 'exa') phase = 'Searching the open web for company websites';
        log(entry.item.query);
        break;
      case 'page':
        execution.searchResults += entry.resultCount;
        if (entry.providerPage) execution.resultPages += 1;
        break;
      case 'complete':
        execution.completedQueries += 1;
        sourceIncomplete ||= entry.rejected === true;
        break;
      case 'request': execution.requests += 1; break;
      case 'failure': execution.failedRequests += 1; break;
      case 'limit': budgetReason = entry.message; break;
      case 'warning':
        if (entry.code?.startsWith('PROVIDER_')) providerUnavailable = entry;
        execution.warnings.push(entry.message);
        break;
      default: break;
    }
    if (entry.message && entry.type !== 'limit') log(entry.message, ['failure', 'warning'].includes(entry.type) ? 'warning' : 'info');
    await flush();
  }
  async function save(address, records) {
    for (const record of records) await store.saveEmail(record, jobId);
    jobEmails.add(address);
  }
  function recordVerdict(address, verdict) {
    if (!verificationStates.includes(verdict?.status)) return;
    checked.set(address, verdict);
    if (verdict.status === 'verified') verifiedEmails.add(address);
  }
  async function verifyCandidates(candidates, newContacts) {
    const limitByVerifiedTarget = verifiedTarget && stopAtTarget;
    if (!verificationRequired || !candidates.length || (limitByVerifiedTarget && targetReached()) || (signal.aborted && !newContacts)) return;
    if (!backgroundVerification) {
      phase = 'Checking mail servers for saved addresses';
      await flush();
    }
    for (let index = 0; index < candidates.length && (!limitByVerifiedTarget || !targetReached());) {
      if (signal.aborted) {
        if (newContacts) {
          for (const address of candidates.slice(index)) await save(address, newContacts.get(address));
        }
        break;
      }
      const size = limitByVerifiedTarget ? Math.min(verificationBatchSize, job.targetEmails - verifiedEmails.size) : verificationBatchSize;
      const batch = candidates.slice(index, index + size);
      if (newContacts) {
        for (const address of batch) await save(address, newContacts.get(address));
      }
      const results = verify === verifyStoredEmails ? await verify(store, batch, undefined, { signal }) : await verify(store, batch);
      for (const [address, verdict] of results) recordVerdict(address, verdict);
      index += size;
      await flush();
    }
  }
  function queueVerification(addresses) {
    if (!addresses.length) return;
    pendingVerification += addresses.length;
    verificationWork = verificationWork.then(() => verifyCandidates(addresses)).catch(() => {
      if (verificationFailed) return;
      verificationFailed = true;
      const message = 'Some saved addresses could not be checked automatically.';
      execution.warnings.push(message);
      log(message, 'warning');
    }).finally(() => { pendingVerification -= addresses.length; });
  }
  async function finishVerification() {
    if (!pendingVerification) return;
    status = 'extracting';
    phase = 'Finishing mailbox verification';
    await flush();
    await verificationWork;
  }
  async function queueNextRound() {
    if (!continuous) return false;
    execution.moreLocations = additionalLocations || plannedLocations.some(location => !searchedLocations.has(searchLocationKey(location)));
    if (targetReached() || providerUnavailable || !execution.moreLocations || searchedLocations.size === previousLocations.length) return false;
    status = 'queued';
    phase = 'Continuing to the next city';
    if (signal.aborted) log('This round reached its time limit.');
    if (budgetReason) log(budgetReason);
    log(phase);
    await flush({ completedAt: null });
    return true;
  }
  const hostOf = url => url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  function reservePage(url) {
    if (signal.aborted || pages.has(url)) return false;
    if (execution.pages >= settings.searchMaxCrawlPages) {
      budgetReason = 'The public page budget was reached.';
      return false;
    }
    const host = hostOf(new URL(url));
    const used = pagesByHost.get(host) || 0;
    if (used >= settings.crawlMaxPagesPerDomain) return false;
    pagesByHost.set(host, used + 1);
    pages.add(url);
    execution.pages += 1;
    return true;
  }

  try {
    const formula = job.mode === 'formula' ? parseSearchFormula(job.query) : null;
    const preferredPaths = formulaContactPaths(formula);
    const allows = url => {
      const source = URL.parse(url);
      return source && ['http:', 'https:'].includes(source.protocol) && !source.username && !source.password &&
        matchesFormulaSite(source, formula);
    };
    if (resume && typeof store.getEmailVerifications === 'function') {
      for (const { address, verification } of await store.getEmailVerifications([...jobEmails])) recordVerdict(address, verification);
      log(continuous && previousExecution?.round ? `Starting search round ${execution.round}. Saved contacts are included.` :
        'Resuming the search with saved contacts.');
    }
    await flush({ startedAt: resume && job.startedAt ? job.startedAt : new Date(), resetWebsiteProgress: resume, error: null, errorCode: null });
    if (resume) {
      const unchecked = [...jobEmails].filter(address => backgroundVerification ? !checked.has(address) : !verifiedEmails.has(address));
      if (backgroundVerification) queueVerification(unchecked);
      else await verifyCandidates(unchecked);
    }
    const batches = signal.aborted || shouldStopDiscovery() ? [] : findBatches(job, formula, {
      event, signal, settings, targetReached, previousLocations, shouldYield
    });
    for await (const candidates of batches) {
      if (signal.aborted) break;
      const websites = [];
      for (const candidate of businessResearch ? companyWebsiteCandidates(candidates) : candidates) {
        if (!allows(candidate.url)) continue;
        const url = new URL(candidate.url);
        url.hash = '';
        const host = hostOf(url);
        const known = domains.has(host);
        if (!known && domains.size >= settings.searchMaxResults) {
          budgetReason = 'The website budget was reached.';
          continue;
        }
        if (seeds.has(url.href) || pages.has(url.href) || (known && ((url.pathname === '/' && !url.search) || !verificationRequired))) continue;
        seeds.add(url.href);
        domains.add(host);
        websites.push({ ...candidate, url: url.href, singlePage: known });
      }
      execution.uniqueWebsites = domains.size;
      if (!websites.length) continue;
      status = 'extracting';
      phase = 'Scanning permitted public pages';
      await flush();
      const newContacts = new Map();
      await runWithConcurrency(websites, settings.crawlConcurrency, async website => {
        if (shouldStopDiscovery() || signal.aborted || execution.pages >= settings.searchMaxCrawlPages) return;
        const selectedHost = hostOf(new URL(website.url));
        const allowPage = url => allows(url) && (job.mode !== 'websites' || hostOf(new URL(url)) === selectedHost);
        const matches = (result, page) => isAllowedEmail(result.email) && allowPage(result.sourceUrl) &&
          isEmailTypeAllowed(result.email, job.emailType || 'all') &&
          matchesFormulaAddress(result.email, formula, { sourceUrl: result.sourceUrl, page, emailDomains: job.emailDomains });
        const { emails, failed, failures, attempts, extracted, duplicates } = await crawl(website.url, {
          signal, reservePage, singlePage: website.singlePage, allowUrl: allowPage, visitedPage: url => pages.has(url), preferredPaths, businessResearch,
          acceptContact: (result, page, publishedLink) => matches(result, page) &&
            relevantBusinessEmail(result.email, result.sourceUrl, { page, publishedLink, official: website.official,
              explicitDomain: Boolean(job.emailDomains?.length || formula?.emailDomains.length) })
        });
        const count = extracted ?? emails.length;
        execution.emailsExtracted += count;
        execution.failedRequests += failures ?? Number(failed);
        execution.duplicatesRemoved += duplicates || 0;
        if (attempts === 0) return;
        processedHosts.add(selectedHost);
        execution.websitesProcessed = processedHosts.size;
        if (failed) log(`Could not read every permitted page on ${new URL(website.url).hostname}.`, 'warning');
        for (const result of emails) {
          if (!matches(result)) continue;
          const record = buildEmailRecord(result, job, website.location);
          const key = record.normalizedEmail;
          if (jobEmails.has(key)) {
            execution.duplicatesRemoved += 1;
            await store.saveEmail(record, jobId);
          } else if (verifiedTarget) {
            const sources = newContacts.get(key);
            if (sources) {
              execution.duplicatesRemoved += 1;
              if (!sources.some(source => source.sourceUrl === record.sourceUrl)) sources.push(record);
            } else newContacts.set(key, [record]);
          } else {
            const pending = pendingEmails.has(key);
            if (pending) execution.duplicatesRemoved += 1;
            else if (shouldStopDiscovery()) continue;
            if (!pending) pendingEmails.add(key);
            try {
              await save(key, [record]);
              if (verificationRequired) newContacts.set(key, [record]);
            } finally {
              pendingEmails.delete(key);
            }
          }
        }
        await store.recordCrawl(jobId, { emailCount: count, uniqueEmailsFound: jobEmails.size, failed });
        await flush();
      });
      const addresses = [...newContacts.keys()];
      if (backgroundVerification) queueVerification(addresses);
      else await verifyCandidates(addresses, verifiedTarget ? newContacts : undefined);
      if (shouldStopDiscovery() || signal.aborted || execution.pages >= settings.searchMaxCrawlPages) break;
      if (domains.size >= settings.searchMaxResults) {
        budgetReason = 'The website budget was reached.';
        break;
      }
      status = 'searching';
      phase = job.mode === 'websites' ? 'Preparing more selected websites' : 'Finding more public business websites';
      await flush();
    }
    await finishVerification();
    if (interrupt?.aborted) return;
    if (await queueNextRound()) return true;
    if (targetReached()) {
      status = 'completed';
      phase = verifiedTarget ? 'Verified email target reached' : 'Email target reached';
      if (!stopAtTarget) {
        if (signal.aborted || execution.pages >= settings.searchMaxCrawlPages || budgetReason) {
          phase = 'Email target reached. Search limit reached';
        } else if (sourceIncomplete) {
          phase = 'Email target reached. Some sources unavailable';
        } else {
          phase = 'Email target reached. Available sources exhausted';
        }
      }
    } else {
      status = 'partial';
      if (providerUnavailable) phase = 'Search provider is unavailable. Results saved';
      else if (continuous && !execution.moreLocations) phase = 'Available search locations exhausted';
      else if (signal.aborted) phase = 'Search time limit reached';
      else if (budgetReason || execution.pages >= settings.searchMaxCrawlPages) phase = 'Search budget exhausted';
      else if (execution.warnings.length && execution.failedRequests && execution.searchResults === 0) phase = 'Search provider returned incomplete results';
      else if (sourceIncomplete && jobEmails.size) phase = 'Some sources unavailable. Results saved';
      else if (execution.generatedQueries && execution.searchResults === 0) phase = 'No matching search results';
      else if (execution.failedRequests && !jobEmails.size) phase = 'No business emails found. Some requests failed';
      else phase = 'Available sources exhausted';
    }
    if (budgetReason && (scanAll || status !== 'completed')) log(budgetReason);
    log(phase);
    await flush({ completedAt: new Date(), error: providerUnavailable?.message ?? null, errorCode: providerUnavailable?.code ?? null });
  } catch (error) {
    await verificationWork;
    if (interrupt?.aborted) return;
    // The recovery loop can pick up the persisted active job after MongoDB reconnects.
    if (isMongoConnectionError(error)) throw error;
    const budgetEnded = error.code === 'SEARCH_BUDGET' || signal.aborted;
    if (budgetEnded && await queueNextRound()) return true;
    if (!budgetEnded) logger.error({ code: error.code, message: error.message, jobId: String(jobId) }, 'Search job failed');
    const reachedAtLimit = budgetEnded && scanAll && targetReached();
    status = reachedAtLimit ? 'completed' : budgetEnded || jobEmails.size ? 'partial' : 'failed';
    phase = reachedAtLimit ? 'Email target reached. Search limit reached' :
      budgetEnded ? (signal.aborted ? 'Search time limit reached' : 'Search budget exhausted') :
      error.code === 'PROVIDER_RATE_LIMIT' ? 'Search provider is cooling down' :
      error.code === 'UNSUPPORTED_QUERY' ? 'Query unsupported' : 'Search interrupted';
    log(budgetEnded ? phase : error.message, budgetEnded ? 'info' : 'error');
    await flush({ error: budgetEnded ? null : error.message, errorCode: error.code || 'SEARCH_FAILED', completedAt: new Date() });
  }
}

export function queueSearchJob(jobId, { resume = false, notBefore = 0 } = {}) {
  const id = String(jobId);
  if (!acceptingSearches || activeSearches.has(id)) return;
  activeSearches.add(id);
  const delay = notBefore - Date.now();
  if (delay > 0) {
    const timer = setTimeout(() => {
      cooldowns.delete(id);
      activeSearches.delete(id);
      queueSearchJob(jobId, { resume, notBefore });
    }, Math.min(delay, 2_147_483_647)).unref();
    cooldowns.set(id, timer);
    return;
  }
  const firstRecovery = resume ? -1 : pendingSearches.findIndex(entry => entry.resume);
  if (firstRecovery === -1) pendingSearches.push({ jobId, resume });
  else pendingSearches.splice(firstRecovery, 0, { jobId, resume });
  runQueuedSearches();
}

export function startSearchQueue({ recoveryIntervalMs = 30_000 } = {}) {
  if (searchRecovery) return;
  acceptingSearches = true;
  const controller = new AbortController();
  const { signal } = controller;
  const finished = (async () => {
    let includePartial = true;
    while (!signal.aborted) {
      try {
        await recoverSearchJobs({ includePartial, signal });
        includePartial = false;
      } catch (err) {
        if (!signal.aborted) logger.warn({ err }, 'Could not recover unfinished searches. Will retry.');
      }
      await delay(recoveryIntervalMs, undefined, { signal, ref: false });
    }
  })().catch(err => {
    if (!signal.aborted) logger.error({ err }, 'Search recovery stopped');
  });
  searchRecovery = { controller, finished };
}

export async function stopSearchQueue() {
  acceptingSearches = false;
  searchRecovery?.controller.abort();
  pendingSearches.length = 0;
  for (const timer of cooldowns.values()) clearTimeout(timer);
  cooldowns.clear();
  for (const controller of runningControllers.values()) controller.abort();
  await Promise.all([searchRecovery?.finished, ...runningWork]);
  searchRecovery = undefined;
  activeSearches.clear();
}

export async function recoverSearchJobs({ store = getStore(), queue = queueSearchJob, includePartial = true, signal } = {}) {
  const jobs = await store.getRecoveryJobs({ includePartial });
  const priority = job => {
    if (job.resumeRequestedAt || (job.status === 'queued' && !job.startedAt)) return 0;
    return job.status === 'partial' ? 2 : 1;
  };
  const submittedAt = job => Date.parse(job.createdAt || job.startedAt) || 0;
  jobs.sort((first, second) => {
    const firstPriority = priority(first);
    const order = firstPriority - priority(second);
    if (order || firstPriority !== 1) return order;
    return submittedAt(second) - submittedAt(first);
  });
  for (const job of jobs) {
    if (signal?.aborted) return;
    if (job.status === 'partial' && !job.resumeRequestedAt) {
      if (!canResumeSearch(job) || job.errorCode === 'UNSUPPORTED_QUERY') continue;
      const verifiedTarget = !job.bulk && job.verificationRequired === true && job.targetBasis !== 'published';
      const count = verifiedTarget ? job.verifiedEmailsFound : job.uniqueEmailsFound;
      if ((count ?? 0) >= job.targetEmails) continue;

      const bulk = job.bulk && { ...job.bulk, running: 0, incomplete: 0, queued: job.bulk.planned - job.bulk.completed };
      if (!await store.requeuePartialJob(job._id, bulk)) continue;
    }
    const notBefore = job.bulk && job.execution?.providerRetryAt;
    if (!signal?.aborted) queue(job._id, { resume: true, ...(notBefore && { notBefore }) });
  }
}

export function resumeBulkSearch(job) {
  const id = String(job._id);
  if (runningControllers.has(id) && !(job.status === 'queued' && job.execution?.providerRetryAt > Date.now())) runningControllers.get(id).abort();
  else queueSearchJob(job._id, { resume: true, notBefore: job.execution?.providerRetryAt });
}

function runQueuedSearches() {
  while (acceptingSearches && pendingSearches.length && runningControllers.size < config.jobConcurrency) {
    const { jobId, resume } = pendingSearches.shift();
    const id = String(jobId);
    const controller = new AbortController();
    runningControllers.set(id, controller);
    const work = new Promise(resolve => setImmediate(resolve)).then(async () => {
      let continueSearch;
      try {
        if (!controller.signal.aborted) continueSearch = await processSearchJob(jobId, {
          resume, interrupt: controller.signal, shouldYield: () => pendingSearches.length > 0
        });
      } catch (error) {
        if (!controller.signal.aborted) logger.error({ err: error, jobId: String(jobId) }, 'Unhandled background search error');
      } finally {
        activeSearches.delete(id);
        runningControllers.delete(id);
        runningWork.delete(work);
        if (controller.signal.aborted || continueSearch) queueSearchJob(jobId, { resume: true, notBefore: continueSearch?.notBefore });
        runQueuedSearches();
      }
    });
    runningWork.add(work);
  }
}

export function isSearchJobActive(id) {
  return activeSearches.has(id);
}

export function isValidObjectId(value) {
  return mongoose.isValidObjectId(value);
}

