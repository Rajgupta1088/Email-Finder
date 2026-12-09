import { Resolver } from 'node:dns/promises';
import { domainToASCII } from 'node:url';
import { config } from '../config.js';
import { resolvePublicUrl } from './safeHttp.js';
import { probeMailbox } from './smtpProbe.js';

const resolver = new Resolver({ timeout: 2000, tries: 1 });
const noDnsRecord = new Set(['ENODATA', 'ENOTFOUND']);
const definitiveCacheMs = 7 * 24 * 60 * 60 * 1000;
const unknownCacheMs = 10 * 60 * 1000;
export const verificationBatchSize = 8;
export const verificationStates = ['verified', 'invalid', 'catch_all', 'risky', 'unknown'];
export const verificationProvider = 'Local SMTP';
let verificationQueue = Promise.resolve();

function parseDomain(value) {
  if (!value || /[\s\u0000-\u001f\u007f/@\\:<>{}\[\]#?%]/u.test(value)) return '';
  const domain = domainToASCII(value).toLowerCase();
  return domain.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain) ? domain : '';
}

function parseEmail(address) {
  const parts = address.split('@');
  if (parts.length !== 2) return null;
  const [local, host] = parts;
  const domain = parseDomain(host);
  if (!domain || !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/i.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  const email = `${local}@${domain}`;
  return email.length <= 254 ? { email, domain } : null;
}

async function mailRoute(domain, dns) {
  let mx;
  try {
    mx = await dns.resolveMx(domain);
  } catch (error) {
    if (error.code === 'ENOTFOUND') return { invalid: 'domain_not_found' };
    if (error.code !== 'ENODATA') throw error;
    mx = [];
  }
  if (mx.length) {
    const servers = mx.sort((a, b) => a.priority - b.priority).map(record => parseDomain(record.exchange.replace(/\.$/, ''))).filter(Boolean);
    if (servers.length) return { servers: [...new Set(servers)] };
    if (mx.length === 1 && mx[0].priority === 0 && ['', '.'].includes(mx[0].exchange)) {
      return { invalid: 'domain_does_not_accept_mail' };
    }
    return { unknown: 'invalid_mail_routing' };
  }

  // SMTP falls back to the domain's address records only when it has no MX record.
  const fallback = await Promise.allSettled([dns.resolve4(domain), dns.resolve6(domain)]);
  if (fallback.some(result => result.status === 'fulfilled' && result.value.length)) return { servers: [domain] };
  if (fallback.every(result => result.status === 'fulfilled' || noDnsRecord.has(result.reason?.code))) {
    return { invalid: 'no_mail_route' };
  }
  return { unknown: 'dns_unavailable' };
}

function untilAbort(start, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(start).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function verifyMailbox(address, {
  dns = resolver, locate = resolvePublicUrl, probe = probeMailbox,
  helo = config.smtpHeloName, from = config.smtpProbeFrom, signal: jobSignal, smtpAvailable = !config.onRender
} = {}) {
  const checkedAt = new Date().toISOString();
  let domainValidated = false;
  const result = (status, detail) => ({ address, verification: { status, detail, checkedAt, provider: verificationProvider, domainValidated } });
  const target = parseEmail(address);
  if (!target) {
    return /["\u0080-\uffff]/u.test(address.split('@')[0])
      ? result('unknown', 'unsupported_address_format') : result('invalid', 'failed_syntax_check');
  }
  const heloName = helo && parseDomain(helo);
  const sender = from && parseEmail(from)?.email;
  const timeout = AbortSignal.timeout(10_000);
  const deadline = jobSignal ? AbortSignal.any([timeout, jobSignal]) : timeout;
  let route;
  try {
    route = await untilAbort(() => mailRoute(target.domain, dns), deadline);
  } catch {
    return result('unknown', 'dns_unavailable');
  }
  if (route.invalid) return result('invalid', route.invalid);
  if (route.unknown) return result('unknown', route.unknown);
  domainValidated = true;
  if (!smtpAvailable) return result('unknown', 'smtp_connection_failed');
  if ((helo && !heloName) || (from && !sender)) return result('unknown', 'invalid_smtp_identity');

  let foundPublicHost = false;
  for (const server of route.servers.slice(0, 2)) {
    if (deadline.aborted) break;
    try {
      const host = await untilAbort(() => locate(`https://${server}/`, { preferIpv4: true }), deadline);
      foundPublicHost = true;
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(6000)]);
      const verdict = await probe({ ...target, server, address: host.address, family: host.family, heloName, sender: sender || '', signal });
      return result(verdict.status, verdict.detail);
    } catch {
      // Try another advertised exchanger only after a connection or protocol failure.
    }
  }
  return result('unknown', foundPublicHost ? 'smtp_connection_failed' : 'mail_server_host_unavailable');
}

function verifyBatch(addresses, signal) {
  const lastByDomain = new Map();
  return Promise.all(addresses.map(address => {
    const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
    const work = (lastByDomain.get(domain) || Promise.resolve()).then(() => verifyMailbox(address, { signal }));
    lastByDomain.set(domain, work);
    return work;
  }));
}

export function verifyStoredEmails(store, addresses, validate = verifyBatch, { signal } = {}) {
  const unique = [...new Set(addresses)];
  const work = verificationQueue.then(async () => {
    const cached = await store.getEmailVerifications(unique);
    const results = new Map(cached.filter(({ verification }) => {
      const ttl = verification?.status === 'unknown' ? unknownCacheMs : definitiveCacheMs;
      return verification?.provider === verificationProvider && verificationStates.includes(verification.status) &&
        Date.parse(verification.checkedAt) > Date.now() - ttl;
    }).map(result => [result.address, result.verification]));
    const pending = unique.filter(address => !results.has(address));
    if (pending.length && !signal?.aborted) {
      const fresh = await validate(pending, signal);
      if (signal?.aborted) return results;
      await store.saveEmailVerifications(fresh);
      for (const { address, verification } of await store.getEmailVerifications(pending)) {
        if (verification?.provider === verificationProvider) results.set(address, verification);
      }
    }
    return results;
  });
  verificationQueue = work.catch(() => {});
  return signal ? untilAbort(() => work, signal).catch(error => {
    if (signal.aborted) return new Map();
    throw error;
  }) : work;
}

export function drainEmailVerification() {
  return verificationQueue;
}
