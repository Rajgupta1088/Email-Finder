const legacyWikidataNotice = 'Wikidata discovers official websites. Web-index strategies and search operators have limited coverage.';
export const activeJobStatuses = ['queued', 'searching', 'discovering', 'extracting'];

export function canResumeSearch(job, now = Date.now()) {
  if (job?.mode !== 'category' || job.resumeRequestedAt) return false;
  if (!job.bulk) return job.status === 'partial' && Boolean(job.expandLocations) && job.execution?.moreLocations !== false;
  if (!job.execution?.moreLocations) return false;
  if (job.status === 'partial' || (job.status === 'queued' && job.execution.providerRetryAt)) return true;
  return ['searching', 'discovering', 'extracting'].includes(job.status) && now - new Date(job.updatedAt).getTime() >= 120_000;
}

export function describeSearchJob(job) {
  if (job?.mode === 'category' && job.execution?.warnings?.includes(legacyWikidataNotice)) {
    job = { ...job, execution: { ...job.execution, warnings: job.execution.warnings.filter(warning => warning !== legacyWikidataNotice) } };
  }
  if (job?.status === 'completed' && (job.uniqueEmailsFound ?? 0) < job.targetEmails) {
    job = { ...job, status: 'partial', progress: { ...job.progress, phase: 'Stopped before reaching the email target' } };
  }
  return job && { ...job, canResume: canResumeSearch(job) };
}
