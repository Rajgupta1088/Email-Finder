import axios from 'axios';
import { config } from '../config.js';
import { buildSearchPlan } from './searchPlan.js';
import { directWebsiteForFormula } from './searchFormula.js';
import { googleSearchPage, googleSearchTransportSettings, requireGoogleSearch } from './googleSearch.js';
import { checkWikidata, wikidataPage } from './wikidataSearch.js';
import { freightDirectorySupports, findFreightWebsites } from './freightDirectory.js';
import { fintechDirectorySupports, findFintechWebsites } from './fintechDirectory.js';
import { findOvertureWebsites, overtureLocation } from './overtureSearch.js';
import { createSearchTransport, SearchProviderError } from './searchProviders.js';
import { logger } from '../utils/logger.js';
import { planSearchLocations, searchLocationKey } from './searchLocations.js';

const braveEndpoint = 'https://api.search.brave.com/res/v1/web/search';

function searchSettings(input, settings) {
  if (input.ownerId) return { ...settings, searchProvider: 'exa', userExaOwnerId: input.ownerId,
    exaApiKey: settings.personalExaKey || '', userExaOnly: true };
  if (input.mode === 'google') {
    return { ...settings, searchProvider: 'google', googleProvider: input.googleProvider,
      serpApiKey: input.googleProvider === 'serpapi' ? settings.serpApiFinderKey || settings.serpApiKey : settings.serpApiKey };
  }
  if (input.webResearch && settings.searchProvider === 'wikidata') return { ...settings, searchProvider: 'exa' };
  return settings;
}

export function buildQueries(input, formula) {
  return buildSearchPlan(input, formula, { provider: 'searxng' }).queries.map(item => item.query);
}

function providerConfiguration(settings) {
  if (settings.searchProvider === 'google') requireGoogleSearch(settings);
  if (settings.searchProvider === 'brave' && !settings.braveSearchApiKey) {
    throw new SearchProviderError('PROVIDER_AUTH', 'Brave Search requires BRAVE_SEARCH_API_KEY in the backend environment.');
  }
  if (!['wikidata', 'brave', 'searxng', 'google', 'exa'].includes(settings.searchProvider)) {
    throw new SearchProviderError('PROVIDER_RESPONSE', 'Set SEARCH_PROVIDER to wikidata, brave, searxng, google or exa.');
  }
}

function transportSettings(settings) {
  return settings.searchProvider === 'google' ? googleSearchTransportSettings(settings) : settings;
}

async function searchPage(query, index, cursor, get, settings) {
  switch (settings.searchProvider) {
    case 'wikidata':
      return wikidataPage(query, cursor, get);
    case 'google':
      return googleSearchPage(query, cursor, get, settings);
    case 'exa': {
      const { exaSearchPage } = await import('./exaSearch.js');
      return exaSearchPage(query, get, settings);
    }
    case 'brave': {
      const data = await get(braveEndpoint, {
        params: { q: query, count: 20, offset: index, result_filter: 'web', safe_search: 'moderate', spellcheck: false },
        headers: { 'X-Subscription-Token': settings.braveSearchApiKey }
      });
      if (data?.type !== 'search' && !data?.query && !Array.isArray(data?.web?.results)) {
        throw new SearchProviderError('PROVIDER_RESPONSE', 'Brave returned an unexpected search response.');
      }
      const items = data.web?.results || [];
      return { websites: items, next: index < 9 && data.query?.more_results_available === true, resultCount: items.length };
    }
    case 'searxng': {
      const headers = settings.searxngApiToken ? { Authorization: `Bearer ${settings.searxngApiToken}` } : {};
      const data = await get(`${settings.searxngUrl.replace(/\/$/, '')}/search`, {
        params: { q: query, format: 'json', pageno: index + 1, categories: 'general' }, headers
      }, body => {
        if (!Array.isArray(body?.results)) throw new SearchProviderError('PROVIDER_RESPONSE', 'SearXNG did not return JSON search results. Check the endpoint and enabled formats.');
        if (!body.results.length && body.unresponsive_engines?.length) {
          const messages = body.unresponsive_engines.flat().join(' ');
          const error = new Error('SearXNG reported unavailable engines');
          const status = /quota/i.test(messages) ? 402 : /too many requests|rate.limit/i.test(messages) ? 429 :
            /forbidden|unauthori[sz]ed|invalid.*key/i.test(messages) ? 403 : 502;
          error.response = { status };
          throw error;
        }
        return body;
      });
      return { websites: data.results, next: data.results.length > 0, resultCount: data.results.length,
        warning: data.unresponsive_engines?.length ? 'Some SearXNG engines did not respond. Results may be incomplete.' : '' };
    }
  }
}

function makePlan(input, formula, settings) {
  if (input.mode === 'google') {
    const query = input.query;
    return { provider: 'google', ...(input.googleProvider && { googleProvider: input.googleProvider }),
      normalized: query, queries: [{ strategy: 'exact', query, providerQuery: query }],
      warnings: [], unsupported: '', truncated: false };
  }
  if (input.mode === 'websites') {
    const query = 'Scan selected company websites';
    return { provider: 'websites', normalized: input.query, queries: [{ strategy: 'exact', query, providerQuery: query }],
      warnings: [], unsupported: '', truncated: false };
  }
  const plan = buildSearchPlan(input, formula, { provider: settings.searchProvider, maxQueries: settings.searchMaxQueries });
  if (input.ownerId) return plan;
  const directUrl = directWebsiteForFormula(formula);
  if (directUrl && (!input.strategies?.length || input.strategies.includes('exact'))) {
    const { normalized } = plan;
    return { ...plan, truncated: false, unsupported: '',
      queries: [{ strategy: 'exact', query: normalized, providerQuery: normalized, directUrl }],
      warnings: ['This preset starts from the specified website. Website crawl rules and formula filters still apply.'] };
  }
  const directories = [];
  if ((settings.searchProvider === 'wikidata' || input.webResearch) && (!input.strategies?.length || input.strategies.includes('directory')) &&
      freightDirectorySupports(input)) {
    const query = `FIATA member directory · ${[input.city, input.state, input.country].filter(Boolean).join(', ')}`;
    directories.unshift({ strategy: 'directory', query, providerQuery: query, directory: true });
  }
  if (input.mode === 'category' && (!input.strategies?.length || input.strategies.includes('directory')) && fintechDirectorySupports(input)) {
    const query = 'FACE fintech member directory · India';
    directories.unshift({ strategy: 'directory', query, providerQuery: query, directory: true, source: 'face' });
  }
  if (input.mode === 'category' && input.city && settings.overtureEnabled &&
      (!input.strategies?.length || input.strategies.includes('directory'))) {
    const location = overtureLocation(input);
    if (location) {
      const query = `Overture Places · ${[input.category, input.city, input.state, input.country].filter(Boolean).join(', ')}`;
      directories.unshift({ strategy: 'directory', query, providerQuery: query, directory: true, source: 'overture' });
    } else {
      plan.warnings.push('The city and country could not be matched for Overture Places. Other configured sources will be used.');
    }
  }
  if (directories.length) {
    const initialQueries = input.webResearch ? plan.queries.slice(0, 2) : [];
    const queries = [...initialQueries, ...directories, ...plan.queries.slice(initialQueries.length)];
    plan.queries = queries.slice(0, settings.searchMaxQueries);
    plan.truncated ||= queries.length > plan.queries.length;
    plan.unsupported = '';
  }
  return plan;
}

function geographicPlan(input, formula, settings, previousLocations = []) {
  if (input.mode !== 'category' || (!input.state && !input.expandLocations)) return makePlan(input, formula, settings);
  const extraQueries = input.strategies?.length === 1 ? 0 : Math.floor(settings.searchMaxQueries / 3);
  const locationBudget = Math.min(settings.searchMaxRequests, settings.searchMaxQueries - extraQueries);
  const limit = input.expandLocations ? locationBudget : 1;
  const excluded = new Set(input.expandLocations ? previousLocations.map(searchLocationKey) : []);
  const candidates = planSearchLocations(input, limit + Number(Boolean(input.expandLocations)), excluded);
  const locations = candidates.slice(0, limit);
  const moreLocations = candidates.length > locations.length;
  if (!locations.length) {
    return { provider: settings.searchProvider, queries: [], locations, moreLocations, warnings: [] };
  }
  let queriesLeft = settings.searchMaxQueries;
  const plans = locations.map((location, index) => {
    const plan = makePlan({ ...input, ...location }, formula, settings);
    let queries = plan.queries;
    if (index) {
      const web = queries.find(item => !item.directory);
      const directory = queries.find(item => item.source === 'overture') || queries.find(item => item.directory);
      const preferred = [web, directory].filter(Boolean);
      queries = [...preferred, ...queries.filter(item => !preferred.includes(item))];
    }
    if (locations.length > 1) {
      const laterLocations = locations.length - index - 1;
      const queryLimit = index || previousLocations.length ? 2 : location.city ? 3 : 1;
      queries = queries.slice(0, Math.min(queryLimit, queriesLeft - laterLocations));
    }
    queriesLeft -= queries.length;
    return { ...plan, queries: queries.map(item => ({ ...item, location })) };
  });
  const initial = plans[0];
  const warnings = [...new Set(plans.flatMap(plan => plan.warnings))];
  if (input.expandLocations && locations.length === 1 && !moreLocations && !previousLocations.length) {
    warnings.push('Automatic expansion found no additional cities within the country.');
  }
  return { ...initial, warnings, locations, moreLocations, queries: plans.flatMap(plan => plan.queries) };
}

export const previewSearch = (input, formula, previousLocations) => geographicPlan(input, formula, searchSettings(input, config), previousLocations);

export function requireSearchConfiguration(plan) {
  if (plan.provider === 'google' && plan.queries.some(query => !query.directUrl) &&
      !plan.queries.some(query => query.directory)) requireGoogleSearch(searchSettings({ mode: 'google', googleProvider: plan.googleProvider }, config));
}

async function directoryPage(item, input, { settings, signal, lookupOverture, lookupFintech }) {
  if (item.source === 'overture') return lookupOverture(input, overtureLocation(input), { settings, signal });
  if (item.source === 'face') return lookupFintech(input, { settings, signal });
  return findFreightWebsites(input);
}

function directoryFailure(item, error) {
  if (item.source === 'face') {
    logger.warn({ operation: 'face-directory', message: error.message }, 'FACE directory lookup failed');
    return new SearchProviderError('PROVIDER_NETWORK', 'The FACE fintech directory is unavailable. Other configured sources will be used.');
  }
  if (item.source !== 'overture') {
    return new SearchProviderError('PROVIDER_NETWORK', 'The FIATA member directory could not be reached.');
  }
  logger.warn({ operation: 'overture-search', message: error.message }, 'Overture Places lookup failed');
  return new SearchProviderError('PROVIDER_NETWORK', error.name === 'TimeoutError'
    ? 'Overture Places timed out. Other configured sources will be used.'
    : 'Overture Places is unavailable. Other configured sources will be used.');
}

export async function testSearch(input, formula, {
  settings = config, lookupOverture = findOvertureWebsites, lookupFintech = findFintechWebsites, ...runtime
} = {}) {
  settings = searchSettings(input, settings);
  const plan = geographicPlan(input, formula, settings);
  const initialInput = plan.locations ? { ...input, ...plan.locations[0] } : input;
  if (plan.unsupported) throw new SearchProviderError('UNSUPPORTED_QUERY', plan.unsupported);
  const warnings = [...plan.warnings];
  const primaryDirectory = input.webResearch && !plan.queries[0]?.directory ? undefined :
    plan.queries.find(item => item.source === 'overture' || item.source === 'face');
  if (primaryDirectory) {
    try {
      const timeout = AbortSignal.timeout(primaryDirectory.source === 'overture' ? settings.overtureTimeoutMs : settings.searchTimeoutMs * 2);
      const signal = runtime.signal ? AbortSignal.any([runtime.signal, timeout]) : timeout;
      const websites = (await directoryPage(primaryDirectory, initialInput, { settings, signal, lookupOverture, lookupFintech })).map(publicResult).filter(Boolean);
      if (websites.length || plan.queries.length === 1) {
        return { provider: primaryDirectory.source, query: primaryDirectory, resultCount: websites.length, websites: websites.slice(0, 5), warnings };
      }
      const name = primaryDirectory.source === 'overture' ? 'Overture Places' : 'The FACE fintech directory';
      warnings.push(`${name} found no matching websites. Other configured sources will be used.`);
    } catch (error) {
      const failure = directoryFailure(primaryDirectory, error);
      if (plan.queries.length === 1 || runtime.signal?.aborted) throw failure;
      warnings.push(failure.message);
    }
  }
  const query = plan.queries.find(item => !item.directory) || plan.queries.find(item => item !== primaryDirectory);
  if (input.mode === 'websites') {
    return { provider: plan.provider, query, resultCount: input.websiteUrls.length,
      websites: input.websiteUrls.slice(0, 5).map(url => publicResult({ url })).filter(Boolean), warnings: [] };
  }
  if (query.directUrl) {
    return { provider: settings.searchProvider, query, resultCount: 1,
      websites: [publicResult({ url: query.directUrl })], warnings };
  }
  providerConfiguration(settings);
  const get = createSearchTransport(transportSettings(settings), { signal: AbortSignal.timeout(settings.searchTimeoutMs * 2), ...runtime });
  const page = query.directory ? { websites: await directoryPage(query, initialInput, { settings, signal: runtime.signal, lookupOverture, lookupFintech }) } :
    await searchPage(query.providerQuery, 0, null, get, settings);
  return { provider: settings.searchProvider, query, resultCount: page.resultCount ?? page.websites.length,
    websites: page.websites.slice(0, 5).map(item => publicResult(item)).filter(Boolean),
    warnings: [...warnings, ...(page.warning ? [page.warning] : [])] };
}

function publicResult(item) {
  const url = typeof item?.url === 'string' && item.url.length <= 2048 ? URL.parse(item.url) : null;
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  url.hash = '';
  return { url: url.href, official: item.official === true };
}

export async function* searchWebsiteBatches(input, formula, {
  settings = config, event = async () => {}, lookupOverture = findOvertureWebsites, lookupFintech = findFintechWebsites,
  targetReached = () => false, shouldYield = () => false, previousLocations = [], checkpointQuery, ...runtime
} = {}) {
  settings = searchSettings(input, settings);
  const plan = geographicPlan(input, formula, settings, previousLocations);
  const expanding = Boolean(input.mode === 'category' && input.expandLocations);
  const { queries } = plan;
  await event({ type: 'plan', ...plan });
  if (plan.unsupported) throw new SearchProviderError('UNSUPPORTED_QUERY', plan.unsupported);
  if (input.mode === 'websites') {
    const item = plan.queries[0];
    const websites = input.websiteUrls.map(url => publicResult({ url })).filter(Boolean);
    await event({ type: 'query', item });
    await event({ type: 'page', resultCount: websites.length });
    await event({ type: 'complete', item });
    for (let index = 0; index < websites.length && !runtime.signal?.aborted; index += 25) {
      yield websites.slice(index, index + 25);
    }
    return;
  }
  let providerRequests = 0;
  const get = createSearchTransport(transportSettings(settings), { ...runtime, event(entry) {
    if (entry.type === 'request') providerRequests += 1;
    return event(entry);
  } });
  let queryError;
  let providerError;
  let succeeded = false;
  let directoryCompleted = false;
  let announcedWikidata = false;
  let pageLimitHit = false;
  const remainingDirectoryBatches = [];
  const remainingWebLocations = new Set(queries.filter(item => item.location && !item.directory).map(item => item.location));
  const canSearchHere = () => !expanding || providerRequests < settings.searchMaxRequests - remainingWebLocations.size;
  let currentLocation;
  async function switchLocation(location) {
    if (!location || location === currentLocation) return;
    const expanded = Boolean(currentLocation) || previousLocations.length > 0;
    currentLocation = location;
    await event({ type: 'location', location, expanded });
  }

  for (const item of queries) {
    if (runtime.signal?.aborted) break;
    const progress = checkpointQuery?.get(plan.provider, item);
    if (progress?.done) continue;
    const locationChanged = item.location && item.location !== currentLocation;
    if (locationChanged) {
      while (!expanding && remainingDirectoryBatches.length && !runtime.signal?.aborted) yield remainingDirectoryBatches.shift();
      if (runtime.signal?.aborted || (currentLocation && (targetReached() || (expanding && shouldYield())))) break;
      remainingWebLocations.delete(item.location);
    }
    if (!item.directory && providerError) continue;
    if (!item.directory && !canSearchHere()) {
      pageLimitHit = true;
      continue;
    }
    if (locationChanged) await switchLocation(item.location);
    const locationInput = currentLocation ? { ...input, ...currentLocation } : input;
    const websiteResult = item => {
      const website = publicResult(item);
      return website && (currentLocation ? { ...website, location: currentLocation } : website);
    };
    const checkpoint = value => checkpointQuery?.save(plan.provider, item, value);
    await event({ type: 'query', item });
    let finished = false;
    try {
      if (item.directUrl) {
        await event({ type: 'page', resultCount: 1 });
        await event({ type: 'complete', item });
        finished = true;
        yield [publicResult({ url: item.directUrl })];
      } else if (item.directory) {
        let websites = progress?.page?.websites;
        if (!websites) {
          if (checkpointQuery) await checkpoint({ requesting: true });
          if (runtime.signal?.aborted) break;
          websites = (await directoryPage(item, locationInput, { settings, signal: runtime.signal, lookupOverture, lookupFintech }))
            .map(websiteResult).filter(Boolean);
          if (checkpointQuery) await checkpoint({ page: { websites } });
        }
        directoryCompleted ||= websites.length > 0 || item.source === 'overture';
        if (item.source === 'overture') {
          if (!websites.length) await event({ type: 'warning', message: 'Overture Places found no company websites matching this category and city.' });
        }
        if (!progress?.page) await event({ type: 'page', resultCount: websites.length });
        if (!checkpointQuery) {
          await event({ type: 'complete', item });
          finished = true;
        }
        const batchSize = input.webResearch ? 12 : 25;
        for (let index = 0; index < websites.length && !runtime.signal?.aborted; index += batchSize) {
          const batch = websites.slice(index, index + batchSize);
          if (!checkpointQuery && input.webResearch && index > 0) remainingDirectoryBatches.push(batch);
          else yield batch;
        }
      } else {
        providerConfiguration(settings);
        if (directoryCompleted && settings.searchProvider === 'wikidata' && !announcedWikidata) {
          announcedWikidata = true;
          await event({ type: 'info', message: 'Checking Wikidata for additional company websites.' });
        }
        const signatures = new Set(progress?.signatures);
        const providerPageLimit = ['brave', 'google'].includes(settings.searchProvider) ? 10 : Infinity;
        const requestedPages = input.scanAll ? settings.searchMaxRequests : settings.searchMaxPagesPerQuery;
        const pageLimit = input.mode === 'google' ? 10 : Math.min(requestedPages, providerPageLimit);
        let cursor = progress?.cursor ?? null;
        let savedPage = progress?.page;
        for (let index = progress?.index ?? 0; index < pageLimit && !runtime.signal?.aborted; index += 1) {
          let page = savedPage;
          const fetched = !page;
          savedPage = undefined;
          if (!page) {
            if (checkpointQuery) await checkpoint({ index, cursor, signatures: [...signatures], requesting: true });
            if (runtime.signal?.aborted) break;
            const { websites: rawWebsites, ...metadata } = await searchPage(item.providerQuery, index, cursor, get, settings);
            page = { ...metadata, websites: rawWebsites.map(websiteResult).filter(Boolean) };
            if (checkpointQuery) await checkpoint({ index, cursor, signatures: [...signatures], page });
          }
          const { websites } = page;
          const signature = page.signature ?? [...new Set(websites.map(website => website.url))].sort().join('\n');
          if (settings.searchProvider !== 'google' && signature && signatures.has(signature)) break;
          if (signature) signatures.add(signature);
          if (fetched) await event({ type: 'page', resultCount: page.resultCount, message: page.warning, providerPage: true });
          const pageCapped = index + 1 >= pageLimit || !canSearchHere();
          if (!page.next || pageCapped) {
            if (page.next) pageLimitHit = true;
            if (!checkpointQuery) {
              await event({ type: 'complete', item });
              finished = true;
            }
          }
          if (websites.length) yield websites;
          if (!page.next || pageCapped || runtime.signal?.aborted) break;
          cursor = page.next;
          if (checkpointQuery) await checkpoint({ index: index + 1, cursor, signatures: [...signatures] });
        }
      }
      if (runtime.signal?.aborted && checkpointQuery) break;
      if (checkpointQuery) await checkpoint({ done: true });
      succeeded = true;
      if (!finished) await event({ type: 'complete', item });
      if (!expanding && !item.directory && remainingDirectoryBatches.length && !runtime.signal?.aborted) yield remainingDirectoryBatches.shift();
    } catch (error) {
      if (runtime.signal?.aborted) break;
      if (item.directory) {
        queryError = directoryFailure(item, error);
        await event({ type: 'failure', code: queryError.code, message: queryError.message });
      } else if (input.webResearch && error instanceof SearchProviderError && error.code !== 'UNSUPPORTED_QUERY') {
        providerError = error;
        await event({ type: error.code === 'SEARCH_BUDGET' ? 'limit' : 'warning', code: error.code,
          message: error.message, retryAt: error.retryAt });
      } else if (error.code === 'UNSUPPORTED_QUERY') {
        if (checkpointQuery) await checkpoint({ done: true });
        queryError = error;
      } else if (directoryCompleted && error instanceof SearchProviderError && error.code !== 'SEARCH_BUDGET') {
        await event({ type: 'failure', code: error.code, message: error.message });
        await event({ type: 'warning', message: error.message });
        await event({ type: 'complete', item, rejected: true });
        break;
      } else {
        throw error;
      }
      await event({ type: 'complete', item, rejected: true });
    }
  }
  for (const batch of remainingDirectoryBatches) {
    if (runtime.signal?.aborted || (expanding && targetReached())) break;
    await switchLocation(batch[0]?.location);
    yield batch;
  }
  if (providerError && !succeeded) throw providerError;
  if (queryError && !succeeded) throw queryError;
  if (queryError) await event({ type: 'warning', message: queryError.message });
  if (plan.truncated || pageLimitHit) await event({ type: 'limit', message: 'The configured query or pagination budget was reached.' });
}

export async function checkSearchProvider() {
  providerConfiguration(config);
  if (config.searchProvider === 'wikidata') return checkWikidata();
  if (config.searchProvider === 'searxng') {
    const headers = config.searxngApiToken ? { Authorization: `Bearer ${config.searxngApiToken}` } : {};
    await axios.get(`${config.searxngUrl.replace(/\/$/, '')}/healthz`, { timeout: 2500, headers, maxRedirects: 0 });
  }
  // Brave has no quota-free health call. Credential validity is confirmed during search.
}
