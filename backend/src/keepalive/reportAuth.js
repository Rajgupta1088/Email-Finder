import { timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from '../config.js';
import { isProductionOrigin, reportAudience, sha256 } from './policy.js';

const issuer = 'https://token.actions.githubusercontent.com';
const repository = 'Rajgupta1088/Email-Finder';
const repositoryId = '1485633718';
const ref = 'refs/heads/main';
const workflowRef = `${repository}/.github/workflows/render-keepalive.yml@${ref}`;
const githubKeys = createRemoteJWKSet(new URL('/.well-known/jwks', issuer), {
  timeoutDuration: 4000, cooldownDuration: 60000
});

const githubReportingEnabled = () => config.onRender && isProductionOrigin(process.env.RENDER_EXTERNAL_URL);
const reportingSecret = () => process.env.KEEPALIVE_SECRET?.trim() ?? '';
export const reportingConfigured = () => githubReportingEnabled() || reportingSecret().length >= 32;

export async function verifyGitHubReportToken(token, key = githubKeys) {
  const { payload } = await jwtVerify(token, key, {
    issuer, audience: reportAudience, algorithms: ['RS256'], maxTokenAge: '6m',
    clockTolerance: 30, requiredClaims: ['exp']
  });
  if (payload.repository !== repository || payload.repository_id !== repositoryId ||
      payload.workflow_ref !== workflowRef || payload.ref !== ref ||
      !['schedule', 'workflow_dispatch'].includes(payload.event_name) ||
      typeof payload.run_id !== 'string' || typeof payload.run_attempt !== 'string') {
    throw new Error('GitHub workflow identity did not match.');
  }
  return { runId: payload.run_id, runAttempt: payload.run_attempt };
}

export async function authenticateReport(header) {
  const secret = reportingSecret();
  if (secret.length >= 32 && timingSafeEqual(Buffer.from(sha256(header)), Buffer.from(sha256(`Bearer ${secret}`)))) return {};
  if (!githubReportingEnabled() || !/^Bearer [a-zA-Z\d_-]+\.[a-zA-Z\d_-]+\.[a-zA-Z\d_-]+$/.test(header)) return null;
  try {
    return await verifyGitHubReportToken(header.slice(7));
  } catch (error) {
    if (error.code === 'ERR_JWKS_TIMEOUT' || error instanceof TypeError) throw error;
    return null;
  }
}
