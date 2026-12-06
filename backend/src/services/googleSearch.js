import { SearchProviderError } from './searchProviders.js';

const endpoint = 'https://www.googleapis.com/customsearch/v1';
const lastStart = 99;

export function requireGoogleSearch(settings) {
  if (!settings.googleSearchApiKey || !settings.googleSearchEngineId) {
    throw new SearchProviderError('PROVIDER_AUTH',
      'Google Search needs an eligible Custom Search API key and engine ID. Set GOOGLE_SEARCH_API_KEY and GOOGLE_SEARCH_ENGINE_ID in .env and restart the app.');
  }
}

export async function googleSearchPage(query, nextStart, get, settings) {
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
  return { websites: items.map(item => ({ url: item?.link })), resultCount: items.length, next };
}
