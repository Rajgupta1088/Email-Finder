import { request } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { productionHealthUrl, resolveTarget } from './policy.js';

export const failureMessages = {
  http: 'Unexpected HTTP status.',
  timeout: 'Request timed out.',
  network: 'Could not reach the public HTTPS endpoint.',
  destination: 'The target did not resolve to an allowed public destination.',
  response: 'The Email Finder health response was invalid.'
};

export function getHealthStatus({ url, address, family }, signal) {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false,
      family,
      signal,
      lookup: (_host, options, answer) => options.all
        ? answer(null, [{ address, family }])
        : answer(null, address, family),
      headers: { 'User-Agent': 'EmailFinderKeepAlive/1.0', 'Cache-Control': 'no-cache', 'Accept-Encoding': 'identity' }
    }, res => {
      res.on('error', reject);
      const httpStatusCode = res.statusCode;
      if (url.href !== productionHealthUrl || httpStatusCode !== 200) {
        resolve({ httpStatusCode });
        res.destroy();
        return;
      }
      let body = '';
      const invalid = () => resolve({ httpStatusCode, invalidResponse: true });
      res.setEncoding('utf8');
      res.on('data', chunk => {
        body += chunk;
        if (body.length <= 4096) return;
        invalid();
        res.destroy();
      });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          const valid = data.status === 'ok' && data.service === 'email-finder' &&
            typeof data.timestamp === 'string' && new Date(data.timestamp).toISOString() === data.timestamp;
          resolve({ httpStatusCode, invalidResponse: !valid });
        } catch {
          invalid();
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

export async function probe(url, timeoutMs, {
  signal: parent, resolve = resolveTarget, get = getHealthStatus
} = {}) {
  const timestamp = new Date().toISOString();
  const start = performance.now();
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  let httpStatusCode = null;
  let failure = 'destination';
  try {
    const pinned = await resolve(url, signal);
    failure = 'network';
    const response = await get(pinned, signal);
    httpStatusCode = response.httpStatusCode ?? null;
    if (httpStatusCode >= 200 && httpStatusCode < 300 &&
        (url !== productionHealthUrl || httpStatusCode === 200) && !response.invalidResponse) failure = null;
    else failure = response.invalidResponse ? 'response' : 'http';
  } catch (error) {
    parent?.throwIfAborted();
    if (deadline.aborted) failure = 'timeout';
    else if (failure === 'destination' && error.code) failure = 'network';
  }
  return {
    timestamp, httpStatusCode, responseTimeMs: Math.round(performance.now() - start),
    success: failure === null, failure
  };
}

export async function probeWithRetries(url, settings, {
  signal, check = probe, wait = delay, onAttempt = () => {}
} = {}) {
  const attempts = [];
  for (let i = 0; i <= settings.retryCount; i += 1) {
    signal?.throwIfAborted();
    if (i) await wait(settings.retryBaseMs * 2 ** (i - 1), undefined, { signal });
    const result = { ...await check(url, settings.requestTimeoutMs, { signal }), attemptNumber: i + 1 };
    attempts.push(result);
    onAttempt(result);
    if (result.success || result.failure === 'destination') break;
  }
  return attempts;
}
