import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseSchedulerConfig, reportAudience, sha256 } from '../backend/src/keepalive/policy.js';
import { probeWithRetries } from '../backend/src/keepalive/probe.js';

const reportUrl = new URL(reportAudience);
const parallelTargets = 5;
const cronMinutes = ['7', '17', '27', '37', '47', '57'];

export function dueTargets(configuration, event, schedule) {
  if (!configuration.enabled) return [];
  if (event === 'workflow_dispatch') return configuration.targets;
  const slot = cronMinutes.indexOf(schedule?.trim().split(/\s+/)[0]);
  if (event !== 'schedule' || slot < 0) throw new Error('Unexpected keep-alive schedule.');
  return configuration.targets.filter(target => (slot * 10) % target.intervalMinutes === 0);
}

async function submitReport(report, secret, signal, log, send, wait) {
  for (let i = 0; i < 3; i += 1) {
    signal.throwIfAborted();
    if (i) await wait(5000 * 2 ** (i - 1), undefined, { signal });
    try {
      const response = await send(reportUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(report)
      });
      if (response.status === 200 && response.headers.get('content-type')?.startsWith('application/json')) {
        const { success, data } = await response.json();
        if (success && Number.isInteger(data?.matched)) {
          log(`Dashboard accepted ${data.matched} of ${report.attempts.length} attempts.`);
          if (data.matched !== report.attempts.length) log('Some scheduled URLs are absent from the dashboard. Check GitHub configuration.');
          return data.matched === report.attempts.length;
        }
      } else {
        await response.body?.cancel();
        log(`Dashboard report attempt ${i + 1} returned HTTP ${response.status}.`);
        if ([400, 401, 403, 404].includes(response.status)) return false;
        continue;
      }
      log(`Dashboard report attempt ${i + 1} returned an invalid receipt.`);
    } catch {
      signal.throwIfAborted();
      log(`Dashboard report attempt ${i + 1} timed out or failed.`);
    }
  }
  return false;
}

async function reportCredential(env, signal, log, send) {
  if (env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    try {
      const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
      url.searchParams.set('audience', reportAudience);
      const response = await send(url, {
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }
      });
      if (response.ok) {
        const { value } = await response.json();
        if (typeof value === 'string' && value) return value;
      } else {
        await response.body?.cancel();
      }
    } catch {
      signal.throwIfAborted();
    }
    log('Could not obtain a GitHub workflow identity token.');
  }
  const secret = env.KEEPALIVE_SECRET?.trim() ?? '';
  return secret.length >= 32 ? secret : null;
}

export async function runKeepAlive(env, {
  signal = new AbortController().signal, log = console.log, check = probeWithRetries, send = fetch, wait = delay
} = {}) {
  if (!env.KEEPALIVE_CONFIG?.trim()) {
    log('No keep-alive repository variable configured. No requests sent.');
    return 0;
  }
  let config;
  try {
    config = parseSchedulerConfig(env.KEEPALIVE_CONFIG);
  } catch {
    log('Invalid keep-alive repository variable. Check the configuration exported by the dashboard.');
    return 1;
  }
  const targets = dueTargets(config, env.GITHUB_EVENT_NAME, env.KEEPALIVE_CRON);
  if (!targets.length) {
    log(config.enabled ? 'No targets due for this slot.' : 'Keep-alive is disabled in GitHub configuration.');
    return 0;
  }
  const startedAt = new Date().toISOString();
  const outcomes = [];
  for (let offset = 0; offset < targets.length; offset += parallelTargets) {
    outcomes.push(...await Promise.all(targets.slice(offset, offset + parallelTargets).map(async ({ url }, index) => {
      const attempts = await check(url, config, {
        signal,
        onAttempt: attempt => log(`Target ${offset + index + 1}, attempt ${attempt.attemptNumber}: ${attempt.success ? 'success' : attempt.failure}; HTTP ${attempt.httpStatusCode ?? 'none'}; ${attempt.responseTimeMs} ms.`)
      });
      return attempts.map(attempt => ({ ...attempt, url }));
    })));
  }
  const failures = outcomes.filter(attempts => !attempts.at(-1).success).length;
  log(`${targets.length - failures}/${targets.length} targets passed.`);
  const credential = await reportCredential(env, signal, log, send);
  if (!credential) {
    log('No report credential available. Checks are recorded in workflow logs only.');
    return 1;
  }
  const report = {
    runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, startedAt,
    revision: sha256(JSON.stringify(config)), attempts: outcomes.flat()
  };
  const delivered = await submitReport(report, credential, signal, log, send, wait);
  if (!delivered) log('Dashboard delivery failed. Check the workflow log for individual probe results.');
  return failures || !delivered ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => controller.abort());
  const log = message => console.log(`[${new Date().toISOString()}] ${message}`);
  try {
    process.exitCode = await runKeepAlive(process.env, { signal: controller.signal, log });
  } catch {
    log(controller.signal.aborted ? 'Keep-alive run cancelled.' : 'Keep-alive run stopped unexpectedly.');
    process.exitCode = 1;
  }
}
