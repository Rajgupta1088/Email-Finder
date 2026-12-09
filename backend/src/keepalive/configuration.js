import { randomUUID } from 'node:crypto';
import { defaultSettings, defaultVariableName, isProductionOrigin, maxTargets, productionHealthUrl,
  resolveTarget, schedulerConfig, sha256 } from './policy.js';
import { reportingConfigured } from './reportAuth.js';

export const keepAliveError = (status, message) => Object.assign(new Error(message), { status, expose: true });

export async function readConfiguration(store) {
  return await store.readConfiguration() ?? {
    revision: 0, targets: [], settings: { ...defaultSettings, updatedAt: null },
    publication: null, receipt: null
  };
}

export async function updateConfiguration(store, change) {
  for (let i = 0; i < 8; i += 1) {
    const current = await readConfiguration(store);
    const next = change(current);
    if (next === current) return current;
    next.revision = current.revision + 1;
    if (await store.saveConfiguration(current.revision, next)) return next;
  }
  throw keepAliveError(409, 'Configuration changed concurrently. Refresh and try again.');
}

export function findTarget({ targets }, id) {
  const target = targets.find(item => item.id === id);
  if (!target) throw keepAliveError(404, 'Monitoring target not found.');
  return target;
}

export function saveTarget(current, input, id) {
  const { targets } = current;
  const existing = id ? findTarget(current, id) : null;
  const timestamp = new Date().toISOString();
  const target = { ...existing, ...input, id: id ?? randomUUID(),
    createdAt: existing?.createdAt ?? timestamp, updatedAt: timestamp };
  if (targets.some(item => item.id !== id && item.url === target.url)) {
    throw keepAliveError(409, 'This URL is already monitored.');
  }
  if (!existing && targets.length >= maxTargets) throw keepAliveError(409, `Up to ${maxTargets} targets can be saved.`);
  return { ...current, targets: existing ? targets.map(item => item.id === id ? target : item) : [...targets, target] };
}

export async function seedRenderTarget(store, externalUrl) {
  if (!isProductionOrigin(externalUrl)) return;
  await updateConfiguration(store, current => current.revision ? current : saveTarget(current, {
    name: 'Email Finder on Render', url: productionHealthUrl, enabled: true, intervalMinutes: null
  }));
}

export function githubConfig(env = process.env) {
  const variableName = env.GITHUB_VARIABLE_NAME?.trim().toUpperCase() || defaultVariableName;
  const owner = env.GITHUB_OWNER?.trim();
  const repository = env.GITHUB_REPOSITORY?.trim();
  const token = env.GITHUB_TOKEN?.trim();
  const enabled = Boolean(token && /^[a-z\d-]+$/i.test(owner ?? '') && /^[a-z\d_.-]+$/i.test(repository ?? '') &&
    repository !== '.' && repository !== '..' && /^KEEPALIVE_[A-Z\d_]+$/.test(variableName) &&
    !['KEEPALIVE_VARIABLE_NAME', 'KEEPALIVE_SCHEDULER_ENABLED'].includes(variableName));
  return { variableName, owner, repository, token, enabled };
}

export function syncStatus(current) {
  const github = githubConfig();
  const value = JSON.stringify(schedulerConfig(current));
  const revision = sha256(value);
  // A newer runner receipt can reveal a manual change made directly on GitHub.
  const published = current.publication?.revision === revision;
  const observed = current.receipt?.revision === revision;
  const newerReceipt = current.receipt && (!current.publication || current.receipt.startedAt > current.publication.timestamp);
  return {
    value, variableName: github.variableName, canPublish: github.enabled,
    state: newerReceipt ? (observed ? 'observed' : 'pending') : (published ? 'published' : 'pending'),
    publishedAt: current.publication?.timestamp ?? null,
    lastReportAt: current.receipt?.receivedAt ?? null,
    reportingConfigured: reportingConfigured()
  };
}

export async function validateDestination(url, signal, resolve = resolveTarget) {
  try {
    await resolve(url, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
  } catch {
    if (signal.aborted) throw keepAliveError(503, 'The server is shutting down. Try again shortly.');
    throw keepAliveError(400, 'The URL must resolve to an allowed public destination. Check its DNS and try again.');
  }
}

export async function publishGitHubVariable(github, value, { signal, send = fetch } = {}) {
  if (!github.enabled) throw keepAliveError(409, 'GitHub publishing is unavailable. Copy the configuration into GitHub.');
  const base = `https://api.github.com/repos/${github.owner}/${github.repository}/actions/variables`;
  const updateUrl = `${base}/${github.variableName}`;
  const body = JSON.stringify({ name: github.variableName, value });
  const deadline = AbortSignal.timeout(10000);
  const options = {
    body, redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: {
      Authorization: `Bearer ${github.token}`, Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2026-03-10'
    }
  };
  const call = async (method, url) => {
    const response = await send(url, { ...options, method });
    await response.body?.cancel();
    return response.status;
  };
  let status;
  try {
    status = await call('PATCH', updateUrl);
    if (status === 404) {
      status = await call('POST', base);
      if (status === 409 || status === 422) status = await call('PATCH', updateUrl);
      else if (status === 201) return;
    }
    if (status === 204) return;
  } catch {
    throw keepAliveError(502, 'GitHub could not be reached. Try publishing again.');
  }
  throw keepAliveError(502, `GitHub rejected the configuration (HTTP ${status}). Check repository access and Variables permission.`);
}
