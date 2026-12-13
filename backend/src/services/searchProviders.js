import axios from 'axios';
import { config } from '../config.js';

const nextRequestAt = new Map();
const pause = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
});

const statuses = {
  PROVIDER_AUTH: 502, PROVIDER_QUOTA: 503, PROVIDER_RATE_LIMIT: 429, PROVIDER_NETWORK: 502,
  PROVIDER_RESPONSE: 502, UNSUPPORTED_QUERY: 422, SEARCH_BUDGET: 503
};

export class SearchProviderError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = statuses[code];
    this.expose = true;
  }
}

function coolingDown(provider, retryAt) {
  return Object.assign(new SearchProviderError('PROVIDER_RATE_LIMIT', `${provider} requests are cooling down. Try again later.`), { retryAt });
}

function retryDelay(headers, now) {
  const value = headers?.['retry-after'];
  if (value) return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Math.max(0, Date.parse(value) - now) || 0;
  const [subscription, , organization] = (headers?.['x-ratelimit-reset'] || '').split(',').map(Number);
  return Math.max(subscription || 0, organization || 0) * 1000;
}

function monthlyQuotaEmpty(headers) {
  const limit = Number(headers?.['x-ratelimit-limit']?.split(',')[1]);
  return limit > 0 && Number(headers?.['x-ratelimit-remaining']?.split(',')[1]) === 0;
}

function classify(error, provider) {
  if (error instanceof SearchProviderError) return error;
  const status = error.response?.status;
  const details = error.response?.data;
  const code = String(details?.error?.code || details?.code || '').toUpperCase();
  const googleReasons = provider === 'google' ?
    [details?.error?.errors, details?.error?.details].flatMap(value => Array.isArray(value) ? value : [])
      .map(item => String(item?.reason).replace(/[^a-z]/gi, '').toLowerCase()) : [];
  const quotaUsed = provider === 'brave' && monthlyQuotaEmpty(error.response?.headers);
  const serpApiQuotaUsed = provider === 'SerpApi' && status === 429 && /run out of searches/i.test(details?.error);
  if (status === 402 || code === 'QUOTA_LIMITED' || (status === 429 && quotaUsed) || serpApiQuotaUsed ||
      googleReasons.some(reason => ['dailylimitexceeded', 'dailylimitexceededunreg', 'quotaexceeded'].includes(reason))) {
    return new SearchProviderError('PROVIDER_QUOTA', `${provider} search quota is exhausted. Check the provider plan or wait for the quota to reset.`);
  }
  if (googleReasons.some(reason => ['ratelimitexceeded', 'userratelimitexceeded'].includes(reason))) {
    return new SearchProviderError('PROVIDER_RATE_LIMIT', 'Google Search is rate-limited. Try again after the provider cooldown.');
  }
  if (provider === 'google' && status === 403 &&
      /\bproject\b.*\b(?:does not have|doesn't have|has no) (?:the )?access to (?:the )?Custom Search JSON API/i.test(String(details?.error?.message || ''))) {
    return new SearchProviderError('PROVIDER_AUTH',
      'Google confirmed that this Cloud project has no Custom Search JSON API access. Use Chrome / Paste results to collect Google pages without an API key.');
  }
  if (provider === 'google' && status === 400 && Array.isArray(details?.error?.errors) &&
      details.error.errors.some(item => item?.location === 'cx')) {
    return new SearchProviderError('PROVIDER_AUTH',
      'Google rejected the Search Engine ID. Copy the ID from the engine’s Overview page into GOOGLE_SEARCH_ENGINE_ID.');
  }
  if (googleReasons.some(reason => ['keyinvalid', 'apikeyinvalid', 'accessnotconfigured', 'servicedisabled', 'apikeyserviceblocked'].includes(reason))) {
    return new SearchProviderError('PROVIDER_AUTH', 'Google Custom Search denied access. Check the API key, project entitlement and search engine ID.');
  }
  if (provider === 'google' && status === 403 && googleReasons.includes('accessdenied')) {
    return new SearchProviderError('PROVIDER_AUTH',
      'Google returned HTTP 403. The current API key was loaded, but its Google Cloud project or key lacks Custom Search JSON API access.');
  }
  if ([401, 403].includes(status) || ['SUBSCRIPTION_TOKEN_INVALID', 'SUBSCRIPTION_TOKEN_MISSING'].includes(code)) {
    return new SearchProviderError('PROVIDER_AUTH', provider === 'searxng' ?
      'SearXNG denied API access. Check authentication and whether JSON search is enabled.' :
      `${provider} denied API access. Check the configured credentials and permissions.`);
  }
  if (status === 429 || ['RATELIMITED', 'MAXLAG', 'RATE_LIMITED'].includes(code)) {
    return new SearchProviderError('PROVIDER_RATE_LIMIT', `${provider} is rate-limited. Try again after the provider cooldown.`);
  }
  if ([400, 414, 422].includes(status) || /BADQUERY|INVALIDQUERY|PARSE/.test(code)) {
    return new SearchProviderError('UNSUPPORTED_QUERY', `${provider} rejected the search query. Check its operator and query-length support.`);
  }
  return new SearchProviderError('PROVIDER_NETWORK', `${provider} search is unavailable. Check the provider connection and try again.`);
}

export function createSearchTransport(settings = config, {
  http = axios, request = (url, options) => options.method === 'POST' ? http.post(url, options.data, options) : http.get(url, options),
  signal, event = async () => {}, now = Date.now, sleep = pause, schedule = nextRequestAt
} = {}) {
  let requests = 0;
  const provider = settings.searchProvider;
  const key = settings.userExaOwnerId ? `exa:${settings.userExaOwnerId}` : provider === 'searxng' ? settings.searxngUrl : provider;
  const state = schedule.get(key) || { nextAt: 0, cooldownUntil: 0, quotaUntil: 0 };
  schedule.set(key, state);
  return async (url, options, decode = value => value) => {
    for (let attempt = 0; attempt <= settings.searchMaxRetries; attempt += 1) {
      if (requests >= settings.searchMaxRequests || signal?.aborted) {
        throw new SearchProviderError('SEARCH_BUDGET', 'Search request or time budget exhausted.');
      }
      const current = now();
      if (state.quotaUntil > current) throw new SearchProviderError('PROVIDER_QUOTA', `${provider} search quota is exhausted. Check the plan or wait for its reset.`);
      const scheduled = Math.max(current, state.nextAt, state.cooldownUntil);
      const delay = scheduled - current;
      if (delay >= settings.searchTimeoutMs) throw coolingDown(provider, scheduled);
      state.nextAt = scheduled + settings.searchRequestIntervalMs;
      if (delay) {
        try { await sleep(delay, signal); } catch { throw new SearchProviderError('SEARCH_BUDGET', 'Search time budget exhausted.'); }
      }
      if (signal?.aborted) throw new SearchProviderError('SEARCH_BUDGET', 'Search time budget exhausted.');
      if (state.quotaUntil > now()) throw new SearchProviderError('PROVIDER_QUOTA', `${provider} search quota is exhausted. Check the plan or wait for its reset.`);
      if (state.cooldownUntil > now()) throw coolingDown(provider, state.cooldownUntil);
      requests += 1;
      await event({ type: 'request' });
      try {
        const { data, headers } = await request(url, {
          timeout: settings.searchTimeoutMs, maxRedirects: 0, maxContentLength: 5_000_000, signal,
          ...options, headers: { Accept: 'application/json', ...options.headers }
        });
        if (provider === 'brave' && monthlyQuotaEmpty(headers)) {
          const reset = Number(headers['x-ratelimit-reset']?.split(',')[1]);
          if (reset > 0) state.quotaUntil = now() + reset * 1000;
        }
        return decode(data, headers);
      } catch (cause) {
        if (signal?.aborted) throw new SearchProviderError('SEARCH_BUDGET', 'Search time budget exhausted.');
        const error = classify(cause, provider);
        await event({ type: 'failure', code: error.code, message: error.message });
        const transient = ['PROVIDER_RATE_LIMIT', 'PROVIDER_NETWORK'].includes(error.code);
        const backoff = Math.max(400 * 2 ** attempt, retryDelay(cause.response?.headers, now()));
        if (error.code === 'PROVIDER_RATE_LIMIT' || cause.response?.headers?.['retry-after']) {
          state.cooldownUntil = Math.max(state.cooldownUntil, now() + backoff);
          error.retryAt = state.cooldownUntil;
        }
        if (error.code === 'PROVIDER_QUOTA') {
          const reset = Number(cause.response?.headers?.['x-ratelimit-reset']?.split(',')[1]);
          if (reset > 0) state.quotaUntil = now() + reset * 1000;
        }
        if (!transient || attempt === settings.searchMaxRetries || backoff >= settings.searchTimeoutMs || requests >= settings.searchMaxRequests) throw error;
        await event({ type: 'retry', message: `Retrying ${provider} after ${backoff} ms.` });
        try { await sleep(backoff, signal); } catch { throw new SearchProviderError('SEARCH_BUDGET', 'Search time budget exhausted.'); }
      }
    }
  };
}
