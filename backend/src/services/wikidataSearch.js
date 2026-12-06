import axios from 'axios';
import { config } from '../config.js';
import { SearchProviderError } from './searchProviders.js';

const endpoint = 'https://www.wikidata.org/w/api.php';
const headers = { 'User-Agent': 'AppLogixEmailFinder/2.0' };

function request(get, params) {
  return get(endpoint, { params: { ...params, format: 'json', formatversion: 2, maxlag: 5 }, headers }, data => {
    if (data?.error) {
      const error = new Error('Wikidata rejected the API request');
      error.response = { data, headers: data.error.lag ? { 'retry-after': String(Math.ceil(data.error.lag)) } : {} };
      throw error;
    }
    return data;
  });
}

export async function checkWikidata() {
  const { data } = await axios.get(endpoint, {
    params: { action: 'query', meta: 'siteinfo', siprop: 'general', format: 'json' },
    headers, timeout: Math.min(2500, config.searchTimeoutMs), maxRedirects: 0, maxContentLength: 500000
  });
  if (!data?.query?.general) throw new Error('Invalid Wikidata response');
}

export async function wikidataPage(query, cursor, get) {
  const data = await request(get, { action: 'query', list: 'search', srsearch: query, srlimit: 25, srnamespace: 0, ...cursor });
  const items = data?.query?.search;
  if (!Array.isArray(items)) throw new SearchProviderError('PROVIDER_RESPONSE', 'Wikidata returned an unexpected search response.');
  const ids = items.map(item => item.title).filter(id => /^Q\d+$/.test(id));
  const websites = [];
  if (ids.length) {
    const result = await request(get, { action: 'wbgetentities', ids: ids.join('|'), props: 'claims' });
    if (!result?.entities) throw new SearchProviderError('PROVIDER_RESPONSE', 'Wikidata returned an unexpected website claims response.');
    for (const id of ids) {
      const claims = result.entities[id]?.claims?.P856 || [];
      const rank = claims.some(claim => claim.rank === 'preferred') ? 'preferred' : 'normal';
      for (const claim of claims.filter(entry => entry.rank === rank)) websites.push({ url: claim.mainsnak?.datavalue?.value, official: true });
    }
  }
  const offset = data.continue?.sroffset;
  const next = Number.isInteger(offset) && offset > (cursor?.sroffset || 0) ? { sroffset: offset, continue: data.continue.continue } : null;
  return { websites, next, resultCount: items.length, signature: ids.join('|') };
}
