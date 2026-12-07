import { maxCaptureQueries } from './research-text.js';

export function buildGoogleQueries(query) {
  const withQuotedLocation = query.replace(/(\bin\s+)\[([^\[\]"]+)\]/i, (_, prefix, location) =>
    `${prefix}"${location.trim()}"`);
  const careQueries = /^care(?=\s+in\s)/i.test(withQuotedLocation) ?
    ['home care', 'senior care', 'personal care'].map(term => withQuotedLocation.replace(/^care/i, `"${term}"`)) : [];
  const contactQueries = ['"contact us"', 'email', '"get in touch"', '"business directory"', 'contact']
    .map(term => `${withQuotedLocation} ${term}`);
  const queries = new Map();
  for (const candidate of [query, withQuotedLocation, ...careQueries, ...contactQueries]) {
    if (candidate.length <= 500 && !queries.has(candidate.toLowerCase())) queries.set(candidate.toLowerCase(), candidate);
    if (queries.size >= maxCaptureQueries) break;
  }
  return [...queries.values()];
}

export function targetsGmail(query) {
  return !/\bOR\b/i.test(query) && /(?:^|[\s(])"?@?gmail\.com"?(?=[\s)]|$)/i.test(query);
}
