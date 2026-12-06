const legacyWikidataNotice = 'Wikidata discovers official websites. Web-index strategies and search operators have limited coverage.';
export const activeJobStatuses = ['queued', 'searching', 'discovering', 'extracting'];

export function describeSearchJob(job) {
  if (job?.mode === 'category' && job.execution?.warnings?.includes(legacyWikidataNotice)) {
    job = { ...job, execution: { ...job.execution, warnings: job.execution.warnings.filter(warning => warning !== legacyWikidataNotice) } };
  }
  if (job?.status === 'completed' && (job.uniqueEmailsFound ?? 0) < job.targetEmails) {
    return { ...job, status: 'partial', progress: { ...job.progress, phase: 'Stopped before reaching the email target' } };
  }
  return job;
}
