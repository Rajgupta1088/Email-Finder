import * as cheerio from 'cheerio';
import robotsParser from 'robots-parser';
import { Worker } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import { config } from '../config.js';
import { safeGet, resolvePublicUrl } from './safeHttp.js';
import { logger } from '../utils/logger.js';
import { extractEmails, extractMailtoEmails, extractStructuredBusinessEmails } from './emailExtraction.js';
import { contactPagePriority } from './businessSiteResearch.js';
import { isExcludedDomain } from './searchFormula.js';

const pagePaths = ['/', '/contact', '/contact-us', '/about', '/services', '/about-us'];
const companyLink = /\b(?:about(?:us)?|contact(?:s|us)?|who[ -]we[ -]are|enquir(?:y|ies)|inquir(?:y|ies)|support|locations?|branches|offices?|services|corporate|company[ -]profile|brochure|impressum|contacto|contato|kontakt)\b/i;
const restrictedPath = /(?:^|\/)(?:log[ -]?in|sign[ -]?in|sign[ -]?up|accounts?|checkout|cart|register|captcha)(?:[./_-]|$)/i;
const policyPath = /(?:^|\/)(?:privacy|terms)(?:[./_-]|$)/i;
const automatedAccessDenied = /(?:automated (?:access|scraping|crawling) is (?:prohibited|not permitted)|(?:do not|must not) (?:scrape|crawl) this (?:site|page)|access denied|verify (?:that )?you are (?:a )?human|just a moment)/i;
const prohibitedByTerms = /(?:must not|shall not|may not|do not|prohibit(?:s|ed)?)\b[^.!?]{0,120}\b(?:scrap(?:e|ing)|crawl(?:ing)?|automated (?:access|collect(?:ion|ing)|extract(?:ion|ing))|robots? or spiders?)\b|\b(?:scraping|crawling|automated (?:access|collection|extraction))\b[^.!?]{0,80}\b(?:is|are) (?:prohibited|forbidden|not (?:allowed|permitted))/i;
const publicPlatforms = ['linkedin.com', 'facebook.com', 'instagram.com', 'youtube.com', 'x.com', 'pinterest.com'];
const businessMailbox = /^(?:accounts?|admin|admissions?|billing|bookings?|business|care|client|commercial|contact|customer|desk|enquir|exports?|help|hello|imports?|info|inquir|marketing|office|operations|orders?|partner|press|pricing|quotes?|reception|reservations?|sales|secretar|service|support|team)(?:[\p{L}\p{N}._+-]*)@/iu;
const personalProviders = ['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com'];
const robotsCache = new Map();
const domainLastRequest = new Map();
const hostCooldown = new Map();
const termsCache = new Map();
const agent = 'AppLogixEmailFinder';
const domainKey = url => new URL(url).hostname.toLowerCase().replace(/^www\./, '');
const denied = (url, policyPage = false) => {
  const path = new URL(url).pathname;
  return isExcludedDomain(domainKey(url), config.crawlDeniedHosts) || restrictedPath.test(path) || (!policyPage && policyPath.test(path));
};
export { extractEmails } from './emailExtraction.js';

function temporarilyBlock(url, retryAfter) {
  const seconds = /^\d+$/.test(retryAfter || '') ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  if (hostCooldown.size >= 2000) hostCooldown.delete(hostCooldown.keys().next().value);
  hostCooldown.set(domainKey(url), Date.now() + Math.max(5 * 60 * 1000, seconds || 0));
}

const inCooldown = url => (hostCooldown.get(domainKey(url)) || 0) > Date.now();

async function waitForDomain(url, delayMs = 0, signal) {
  signal?.throwIfAborted();
  const key = domainKey(url);
  const now = Date.now();
  const scheduled = Math.max(now, domainLastRequest.get(key) || 0);
  if (scheduled - now >= config.crawlTimeoutMs) throw new Error('The site requires a longer interval between requests');
  if (domainLastRequest.size >= 5000 && !domainLastRequest.has(key)) domainLastRequest.delete(domainLastRequest.keys().next().value);
  domainLastRequest.set(key, scheduled + Math.max(config.crawlDomainDelayMs, delayMs, 0));
  if (scheduled > now) await delay(scheduled - now, undefined, { signal });
  signal?.throwIfAborted();
}

function withDeadline(run, timeoutMs, signal) {
  const controller = new AbortController();
  const deadline = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  deadline.throwIfAborted();
  const timer = setTimeout(() => controller.abort(new Error('Public page request timed out')), timeoutMs);
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(deadline.reason);
    deadline.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => run(deadline)).then(resolve, reject);
  }).finally(() => {
    clearTimeout(timer);
    deadline.removeEventListener('abort', abort);
  });
}

async function getRobots(baseUrl) {
  const origin = new URL(baseUrl).origin;
  const cached = robotsCache.get(origin);
  if (cached?.expires > Date.now()) return cached.parser;
  const robotsUrl = `${origin}/robots.txt`;
  const parser = (async () => {
    try {
      const response = await withDeadline(async signal => {
        await waitForDomain(robotsUrl, 0, signal);
        return safeGet(robotsUrl, { timeoutMs: config.crawlTimeoutMs, maxBytes: 100000, maxRedirects: config.crawlMaxRedirects, signal });
      }, config.crawlTimeoutMs);
      if (response.status >= 300) throw new Error('Unexpected robots.txt redirect');
      return robotsParser(robotsUrl, response.data);
    } catch (error) {
      if ([404, 410].includes(error.response?.status)) return robotsParser(robotsUrl, '');
      logger.warn({ origin, status: error.response?.status }, 'robots.txt unavailable; disallowing crawl');
      return robotsParser(robotsUrl, 'User-agent: *\nDisallow: /');
    }
  })();
  if (robotsCache.size >= 2000) robotsCache.delete(robotsCache.keys().next().value);
  robotsCache.set(origin, { parser, expires: Date.now() + 10 * 60 * 1000 });
  return parser;
}

export async function fetchPublicPage(url, {
  maxBytes = config.crawlMaxPageBytes, timeoutMs = config.crawlTimeoutMs, binary = false, signal,
  allowUrl = () => true, allowRedirectRequest = () => true, policyPage = false
} = {}) {
  const blocked = value => denied(value, policyPage);
  if (blocked(url) || inCooldown(url) || !allowUrl(url)) return null;
  return withDeadline(async signal => {
    await resolvePublicUrl(url);
    signal.throwIfAborted();
    const robots = await getRobots(url);
    if (!robots.isAllowed(url, agent)) return null;
    await waitForDomain(url, (robots.getCrawlDelay(agent) || 0) * 1000, signal);
    if (inCooldown(url)) return null;
    return safeGet(url, {
      timeoutMs, maxBytes, maxRedirects: config.crawlMaxRedirects, binary, signal,
      headers: { Accept: 'text/html,application/xhtml+xml,application/pdf' },
      validateRedirect: async redirectUrl => {
        if (blocked(redirectUrl) || inCooldown(redirectUrl) || !allowUrl(redirectUrl) || !allowRedirectRequest(redirectUrl)) throw new Error('Redirect destination is outside the permitted crawl scope');
        const redirectRobots = await getRobots(redirectUrl);
        if (!redirectRobots.isAllowed(redirectUrl, agent)) throw new Error('Redirect destination disallows crawling in robots.txt');
        await waitForDomain(redirectUrl, (redirectRobots.getCrawlDelay(agent) || 0) * 1000, signal);
      }
    });
  }, timeoutMs, signal);
}

async function permitsTerms($, pageUrl, fetchPage, reservePage, signal) {
  const origin = new URL(pageUrl).origin;
  const link = $('a[rel~="terms-of-service" i], footer a').toArray().find(node => {
    return /\bterms-of-service\b/i.test($(node).attr('rel') || '') ||
      /^terms (?:of (?:service|use)|and conditions)$/i.test($(node).text().trim());
  });
  if (!link) return true;
  const href = $(link).attr('href');
  const url = href && URL.parse(href, pageUrl);
  // Keep policy checks on the same site and within the ordinary crawl budget.
  if (!url || (url.origin !== origin) || url.username || url.password) return false;
  url.hash = '';
  const previous = termsCache.get(url.href);
  if (previous?.expires > Date.now()) return previous.allowed;
  if (!reservePage(url.href)) return false;
  const allowed = (async () => {
    try {
      const response = await fetchPage(url.href, {
        policyPage: true, maxBytes: Math.min(config.crawlMaxPageBytes, 400000), signal,
        allowUrl: redirect => new URL(redirect).origin === origin, allowRedirectRequest: reservePage
      });
      if (!response || !/html|xhtml|plain/i.test(response.headers['content-type'] || '')) return false;
      const terms = cheerio.load(response.data);
      terms('script, style, template, noscript').remove();
      return !prohibitedByTerms.test(terms('body').text().replace(/\s+/g, ' '));
    } catch {
      return false;
    }
  })();
  if (termsCache.size >= 1000) termsCache.delete(termsCache.keys().next().value);
  termsCache.set(url.href, { allowed, expires: Date.now() + 10 * 60 * 1000 });
  return allowed;
}

function linkedCompanyPages($, pageUrl, prioritizeContacts) {
  const origin = new URL(pageUrl).origin;
  const company = new Map();
  for (const link of $('a[href]').toArray()) {
    const href = $(link).attr('href');
    if (!href || href.startsWith('#') || /\bnofollow\b/i.test($(link).attr('rel') || '')) continue;
    const url = URL.parse(href, pageUrl);
    if (!url || url.origin !== origin || url.username || url.password || denied(url.href)) continue;
    url.hash = '';
    const label = `${$(link).text()} ${url.pathname.replaceAll(/[_-]/g, ' ')}`;
    const priority = prioritizeContacts ? contactPagePriority(label) : 0;
    if (priority || companyLink.test(label) || /(?:brochure|company[-_]profile).*\.pdf$/i.test(url.pathname)) {
      company.set(url.href, Math.max(company.get(url.href) || 0, priority));
    }
  }
  return [...company].sort((first, second) => second[1] - first[1]).map(([url]) => url);
}

function readPdf(bytes, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pdfWorker.js', import.meta.url), {
      workerData: { bytes, maxPages: config.crawlMaxPdfPages }, resourceLimits: { maxOldGenerationSizeMb: 128 }
    });
    const timeout = AbortSignal.timeout(Math.min(config.crawlTimeoutMs, 6000));
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const abort = () => finish(null);
    const finish = result => {
      combined.removeEventListener('abort', abort);
      void worker.terminate().catch(() => {});
      if (result) resolve(result);
      else reject(new Error('PDF text could not be read within the crawl limits'));
    };
    worker.once('message', finish);
    worker.once('error', abort);
    worker.once('exit', abort);
    if (combined.aborted) abort();
    else combined.addEventListener('abort', abort, { once: true });
  });
}

export function relevantBusinessEmail(email, sourceUrl, { explicitDomain = false, page, publishedLink = false, official = false } = {}) {
  const host = domainKey(sourceUrl);
  const domain = email.split('@').at(-1);
  if (isExcludedDomain(host, [domain]) || isExcludedDomain(domain, [host])) return true;
  const companyPage = companyLink.test(new URL(sourceUrl).pathname.replaceAll(/[_-]/g, ' ')) ||
    companyLink.test(page?.title || '') || page?.type === 'pdf' || (official && URL.parse(sourceUrl)?.pathname === '/');
  const contact = businessMailbox.test(email);
  if (contact && !personalProviders.includes(domain)) return Boolean(companyPage || publishedLink);
  if (contact && (companyPage || publishedLink)) return true;
  return Boolean(companyPage && (publishedLink || explicitDomain));
}

export async function crawlWebsite(rawUrl, { fetchPage = fetchPublicPage, reservePage = () => true, allowUrl = () => true, signal,
  acceptContact = () => true, onPageContacts, singlePage = false, visitedPage = () => false, preferredPaths = [], businessResearch = false } = {}) {
  const source = new URL(rawUrl);
  source.hash = '';
  const discovered = new Map();
  const visited = new Set();
  let attempts = 0;
  let failures = 0;
  let extracted = 0;
  let duplicates = 0;
  const standalone = singlePage || isExcludedDomain(source.hostname, publicPlatforms) || /\.pdf$/i.test(source.pathname);
  const preferred = standalone ? [] : preferredPaths.map(path => new URL(path, source.origin).href);
  let candidates = standalone ? [source.href] : [...new Set([source.href, ...preferred, ...pagePaths.map(path => new URL(path, source.origin).href)])];

  while (candidates.length && attempts < config.crawlMaxPagesPerDomain && !signal?.aborted) {
    const url = candidates.shift();
    if (visited.has(url) || visitedPage(url) || denied(url) || inCooldown(url) || !allowUrl(url)) continue;
    if (!reservePage(url)) break;
    visited.add(url);
    attempts += 1;
    const pageContacts = onPageContacts ? [] : undefined;
    try {
      const response = await fetchPage(url, { binary: true, signal, allowUrl, allowRedirectRequest: reservePage });
      if (!response) continue;
      const pageUrl = response.finalUrl || url;
      if (!allowUrl(pageUrl) || (attempts > 1 && domainKey(pageUrl) !== domainKey(url))) continue;
      visited.add(pageUrl);
      const type = response.headers['content-type'] || '';
      let directives = response.headers['x-robots-tag'] || '';
      let linked = [];
      let mailto = [];
      let page;
      if (/application\/pdf/i.test(type)) {
        if (/\b(?:none|noindex|nosnippet|noai)\b/i.test(directives)) continue;
        page = await readPdf(new Uint8Array(response.data), signal);
      } else if (/html|xhtml/i.test(type)) {
        const charset = /charset\s*=\s*"?([\w-]+)/i.exec(type)?.[1];
        const $ = Buffer.isBuffer(response.data) ? cheerio.loadBuffer(response.data, {
          encoding: { transportLayerEncodingLabel: charset }
        }) : cheerio.load(response.data);
        directives += ' ' + $('meta[name="robots" i],meta[name="AppLogixEmailFinder" i]').map((_, node) => $(node).attr('content')).get().join(' ');
        if (/\b(?:none|noindex|nosnippet|noai)\b/i.test(directives)) continue;
        const title = $('title').first().text();
        if (automatedAccessDenied.test(title) || $('form[action*="captcha" i], form input[type="password"]').length) {
          temporarilyBlock(pageUrl);
          failures += 1;
          break;
        }
        const structured = businessResearch ? extractStructuredBusinessEmails($, pageUrl) : [];
        $('script, style, template, noscript, svg, [hidden], [aria-hidden="true"]').remove();
        const text = $('body').find('*').addBack().contents().toArray().filter(node => node.type === 'text').map(node => node.data).join(' ');
        if (automatedAccessDenied.test(text.slice(0, 16000))) {
          temporarilyBlock(pageUrl);
          failures += 1;
          break;
        }
        if (!await permitsTerms($, pageUrl, fetchPage, reservePage, signal)) {
          temporarilyBlock(pageUrl);
          break;
        }
        const host = domainKey(pageUrl);
        if (isExcludedDomain(host, publicPlatforms) && !(
          (isExcludedDomain(host, ['linkedin.com']) && /^\/company\//i.test(new URL(pageUrl).pathname)) ||
          /\b(?:business page|business address|our services|contact us|company profile)\b/i.test(text.slice(0, 16000))
        )) continue;
        const publishedAt = $('meta[property="article:published_time"], meta[name="datePublished"], meta[itemprop="datePublished"]').first().attr('content');
        page = { title, text, publishedAt, type: 'html' };
        mailto = [...$('a[href]').toArray().flatMap(link => extractMailtoEmails($(link).attr('href'))), ...structured];
        if (!standalone && !/\bnofollow\b/i.test(directives)) linked = linkedCompanyPages($, pageUrl, businessResearch);
      } else continue;
      const links = new Set(mailto);
      const occurrences = [...extractEmails(page.text, { deduplicate: false }), ...mailto];
      const addresses = [...new Set(occurrences)];
      extracted += occurrences.length;
      duplicates += occurrences.length - addresses.length;
      for (const email of addresses) {
        const contact = { email, sourceUrl: pageUrl };
        if (!acceptContact(contact, page, links.has(email))) continue;
        const key = `${email}\0${pageUrl}`;
        if (discovered.has(key)) duplicates += 1;
        else {
          discovered.set(key, contact);
          pageContacts?.push(contact);
        }
      }
      candidates = [...new Set([...preferred, ...linked, ...candidates])].filter(candidate => !visited.has(candidate));
    } catch (error) {
      if (signal?.aborted) break;
      if (![404, 410].includes(error.response?.status)) failures += 1;
      if ([401, 403, 429, 451].includes(error.response?.status)) {
        temporarilyBlock(url, error.response?.headers?.['retry-after']);
        break;
      }
    }
    if (pageContacts?.length) await onPageContacts(pageContacts);
  }
  return { emails: [...discovered.values()], failed: failures > 0, failures, attempts, extracted, duplicates };
}

export async function runWithConcurrency(items, concurrency, callback) {
  let next = 0;
  let failure;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length && !failure) {
      const index = next;
      next += 1;
      try { await callback(items[index], index); }
      catch (error) { failure = error; }
    }
  }));
  if (failure) throw failure;
}
