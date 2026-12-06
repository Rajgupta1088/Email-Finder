import { SearchProviderError } from './searchProviders.js';

const endpoint = 'https://mcp.exa.ai/mcp?tools=web_search_exa';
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

export async function exaSearchPage(query, get, settings) {
  const websites = await get(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...(settings.exaApiKey ? { 'x-api-key': settings.exaApiKey } : {})
    },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: toolName, arguments: { query, objective, numResults: resultLimit }
    } }
  }, decodeSearch);
  return { websites, next: null, resultCount: websites.length };
}
