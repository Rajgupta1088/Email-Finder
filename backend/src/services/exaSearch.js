import Exa from 'exa-js';
import { SearchProviderError } from './searchProviders.js';

const mcpEndpoint = 'https://mcp.exa.ai/mcp?tools=web_search_exa';
const apiBase = 'https://api.exa.ai';
const toolName = 'web_search_exa';
const resultLimit = 15;
const objective = 'Find distinct first-party company websites in the requested industry and location. Prefer homepages, company profiles on their own domains, and local office or contact pages. Exclude generic directories, social media, news, classifieds, and results outside the requested location.';

function readMessages(response) {
  if (response && typeof response === 'object') return [response];
  if (typeof response !== 'string') return [];
  return response.split(/\r?\n\r?\n/).flatMap(event => {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    try { return data ? [JSON.parse(data)] : []; }
    catch { return []; }
  });
}

function decodeSearch(response) {
  const message = readMessages(response).find(message => message?.jsonrpc === '2.0' && message.id === 1);
  const result = message?.result;
  const blocks = Array.isArray(result?.content) ? result.content.filter(block => block?.type === 'text' && typeof block.text === 'string') : [];
  if (message?.error || result?.isError) {
    const detail = message.error?.message || blocks[0]?.text || '';
    if (/rate[ -]?limit|too many requests|\b429\b/i.test(detail)) {
      throw Object.assign(new Error('Exa rate limit'), { response: { status: 429 } });
    }
    throw new SearchProviderError('PROVIDER_RESPONSE', 'Exa could not complete the web search.');
  }
  if (!Array.isArray(result?.content)) throw new SearchProviderError('PROVIDER_RESPONSE', 'Exa returned an unexpected web-search response.');
  const urls = blocks.flatMap(({ text }) => [...text.matchAll(/^Title:[^\r\n]*\r?\nURL: (https?:\/\/\S+)(?=\r?$)/gm)]
    .map(([, url]) => url));
  if (!urls.length && blocks.length && !blocks.some(({ text }) => /no (?:web search )?results (?:were )?found/i.test(text))) {
    throw new SearchProviderError('PROVIDER_RESPONSE', 'Exa returned results without recognizable website links.');
  }
  return [...new Set(urls)].slice(0, resultLimit).map(url => ({ url }));
}

async function authenticatedSearch(query, get, apiKey) {
  const client = new Exa(apiKey, {
    baseURL: apiBase,
    warnings: 'silent',
    // Use the same request budget, cancellation and Retry-After handling as the other providers.
    fetch: async (url, options) => Response.json(await get(url, {
      method: options.method,
      headers: Object.fromEntries(new Headers(options.headers)),
      data: JSON.parse(options.body)
    }))
  });
  // The crawler reads contact pages separately. Exa only needs to supply candidate URLs.
  const data = await client.search(query, { objective, numResults: resultLimit, contents: false });
  if (!Array.isArray(data?.results)) {
    throw new SearchProviderError('PROVIDER_RESPONSE', 'Exa returned an unexpected Search API response.');
  }
  const urls = data.results.map(result => result?.url).filter(url => typeof url === 'string' && /^https?:\/\//i.test(url));
  return [...new Set(urls)].slice(0, resultLimit).map(url => ({ url }));
}

function keylessSearch(query, get) {
  return get(mcpEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json'
    },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: toolName, arguments: { query, objective, numResults: resultLimit }
    } }
  }, decodeSearch);
}

export async function exaSearchPage(query, get, settings) {
  if (settings.userExaOnly && !settings.exaApiKey) throw new SearchProviderError('PROVIDER_AUTH', 'A personal Exa API key is required.');
  const websites = settings.exaApiKey ? await authenticatedSearch(query, get, settings.exaApiKey) : await keylessSearch(query, get);
  return { websites, next: null, resultCount: websites.length };
}
