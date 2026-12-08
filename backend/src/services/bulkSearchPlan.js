export const standardSearchLimit = 1000;
export const bulkSearchLimit = 20000;
const batchSize = 100;

export function bulkSearchPlan(targetEmails) {
  return {
    batchSize, planned: Math.ceil(targetEmails / batchSize), completed: 0, running: 0,
    queued: Math.ceil(targetEmails / batchSize), incomplete: 0
  };
}
