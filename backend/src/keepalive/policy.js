import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { isPublicIp, resolvePublicUrl } from '../services/publicUrl.js';

export const intervals = [10, 20, 30, 60];
export const maxTargets = 10;
export const maxRetries = 2;
export const maxUrlLength = 512;
export const timeoutRange = { min: 1000, max: 30000 };
export const backoffRange = { min: 1000, max: 30000 };
export const defaultSettings = {
  enabled: true, defaultIntervalMinutes: 10, requestTimeoutMs: 20000, retryCount: 2, retryBaseMs: 30000
};
export const productionHealthUrl = 'https://email-finder-1-7c4s.onrender.com/health';
export const reportAudience = new URL('/api/keepalive/report', productionHealthUrl).href;
export const isProductionOrigin = value => URL.parse(value ?? '')?.origin === new URL(productionHealthUrl).origin;
export const defaultVariableName = 'KEEPALIVE_CONFIG';
export const retentionDays = 30;
export const historyCutoff = () => new Date(Date.now() - retentionDays * 86400000).toISOString();

export const sha256 = value => createHash('sha256').update(value).digest('hex');

export function targetUrl(input) {
  if (typeof input !== 'string' || input.length > maxUrlLength ||
      !/^https:\/\/[^?#\s\\]+$/i.test(input)) {
    throw new Error('Enter an HTTPS URL without credentials, a query string, or a fragment.');
  }
  const url = URL.parse(input);
  if (!url || url.username || url.password || url.port || /^https:\/\/[^/]*@/i.test(input)) {
    throw new Error('Enter a public HTTPS URL on port 443 without credentials.');
  }
  if (url.hostname.endsWith('.')) url.hostname = url.hostname.slice(0, -1);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname) ? !isPublicIp(hostname) :
    (!hostname.includes('.') || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(hostname))) {
    throw new Error('Private or local destinations are not allowed.');
  }
  if (url.href.length > maxUrlLength) throw new Error('The normalized URL is too long.');
  return url.href;
}

export async function resolveTarget(input, signal, resolve = resolvePublicUrl) {
  const canonical = targetUrl(input);
  signal.throwIfAborted();
  // DNS lookup itself cannot be cancelled. Discard late answers and never open a socket after abort.
  return new Promise((resolveResult, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => resolve(canonical, { preferIpv4: true })).then(result => {
      signal.throwIfAborted();
      return result;
    }).then(resolveResult, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function schedulerConfig({ targets, settings }) {
  return {
    enabled: settings.enabled,
    requestTimeoutMs: settings.requestTimeoutMs,
    retryCount: settings.retryCount,
    retryBaseMs: settings.retryBaseMs,
    targets: settings.enabled ? targets.filter(target => target.enabled).map(target => ({
      url: target.url, intervalMinutes: target.intervalMinutes ?? settings.defaultIntervalMinutes
    })).sort((first, second) => first.url < second.url ? -1 : Number(first.url > second.url)) : []
  };
}

export function parseSchedulerConfig(input) {
  const { enabled, requestTimeoutMs, retryCount, retryBaseMs, targets } = JSON.parse(input);
  const inRange = (value, { min, max }) => Number.isInteger(value) && value >= min && value <= max;
  if (typeof enabled !== 'boolean' || !inRange(requestTimeoutMs, timeoutRange) ||
      !inRange(retryCount, { min: 0, max: maxRetries }) || !inRange(retryBaseMs, backoffRange) ||
      !Array.isArray(targets) || targets.length > maxTargets) throw new Error('Invalid keep-alive configuration.');
  const normalized = targets.map(({ url, intervalMinutes }) => {
    if (!intervals.includes(intervalMinutes)) throw new Error('Invalid target interval.');
    return { url: targetUrl(url), intervalMinutes };
  });
  if (new Set(normalized.map(target => target.url)).size !== normalized.length) throw new Error('Duplicate target URLs.');
  return schedulerConfig({
    settings: { enabled, requestTimeoutMs, retryCount, retryBaseMs },
    targets: normalized.map(target => ({ ...target, enabled: true }))
  });
}
