import { config } from '../config.js';
import { createSearchTransport, SearchProviderError } from './searchProviders.js';

const endpoint = 'https://www.googleapis.com/customsearch/v1';
const lastStart = 99;
const serpApiEndpoint = 'https://serpapi.com/search.json';
export const maxGoogleResultPages = 10;

export function requireGoogleSearch(settings) {
  if (settings.googleProvider === 'serpapi' && !settings.serpApiKey) {
    throw new SearchProviderError('PROVIDER_AUTH', 'Add SERPAPI_FINDER_API_KEY to the backend environment to use the SerpApi tab.');
  }
  if (!settings.serpApiKey && (!settings.googleSearchApiKey || !settings.googleSearchEngineId)) {
    throw new SearchProviderError('PROVIDER_AUTH',
      'Automatic Google Search needs a configured search provider. Use Chrome / Paste results without a key, or configure SERPAPI_API_KEY or GOOGLE_SEARCH_API_KEY and GOOGLE_SEARCH_ENGINE_ID from an eligible project.');
  }
}

export function googleSearchTransportSettings(settings) {
  return { ...settings, searchProvider: settings.serpApiKey ? 'SerpApi' : 'google' };
}

function resultText(item) {
  return {
    url: item?.link,
    title: typeof item?.title === 'string' ? item.title.slice(0, 500) : '',
    snippet: typeof item?.snippet === 'string' ? item.snippet.slice(0, 2000) : ''
  };
}

async function serpApiGooglePage(query, start, get, apiKey) {
  return get(serpApiEndpoint, {
    params: { engine: 'google', q: query, start, safe: 'active', api_key: apiKey }
  }, data => {
    if (data?.search_metadata?.status !== 'Success' ||
      (data.organic_results != null && !Array.isArray(data.organic_results))) {
      throw new SearchProviderError('PROVIDER_RESPONSE', 'SerpApi could not return a completed Google search. Try again or paste Google result links.');
    }
    const items = data.organic_results || [];
    const nextLink = URL.parse(data.serpapi_pagination?.next || '');
    const index = Number(nextLink?.searchParams.get('start'));
    const next = nextLink?.origin === 'https://serpapi.com' && Number.isSafeInteger(index) && index > start ? index : null;
    return { websites: items.map(resultText), resultCount: items.length, next };
  });
}

export async function googleSearchPage(query, nextStart, get, settings) {
  if (settings.serpApiKey) return serpApiGooglePage(query, nextStart ?? 0, get, settings.serpApiKey);
  const start = nextStart ?? 1;
  const data = await get(endpoint, {
    params: {
      key: settings.googleSearchApiKey,
      cx: settings.googleSearchEngineId,
      q: query,
      start,
      num: Math.min(10, 100 - start),
      safe: 'active'
    }
  });
  if (data?.kind !== 'customsearch#search' || (data.items != null && !Array.isArray(data.items))) {
    throw new SearchProviderError('PROVIDER_RESPONSE', 'Google returned an unexpected Custom Search response.');
  }
  const items = data.items || [];
  const index = data.queries?.nextPage?.[0]?.startIndex;
  const next = items.length && Number.isInteger(index) && index > start && index <= lastStart ? index : null;
  return { websites: items.map(resultText), resultCount: items.length, next };
}

export async function readGoogleResultText(query, maxPages, { settings = config, signal, ...runtime } = {}) {
  requireGoogleSearch(settings);
  const timeout = AbortSignal.timeout(120_000);
  const get = createSearchTransport(googleSearchTransportSettings(settings), {
    ...runtime, signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  const results = [];
  let pagesRead = 0;
  let cursor = null;
  let warning;
  while (pagesRead < maxPages) {
    let page;
    try {
      page = await googleSearchPage(query, cursor, get, settings);
    } catch (error) {
      if (!pagesRead || !(error instanceof SearchProviderError)) throw error;
      warning = error.message;
      break;
    }
    pagesRead += 1;
    for (const item of page.websites) {
      const url = typeof item.url === 'string' && item.url.length <= 2048 ? URL.parse(item.url) : null;
      if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        results.push({ ...item, url: url.href });
      }
    }
    if (page.next == null) break;
    cursor = page.next;
  }
  return { pagesRead, results, warning };
}
