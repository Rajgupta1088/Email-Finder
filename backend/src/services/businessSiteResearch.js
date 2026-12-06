import { isExcludedDomain } from './searchFormula.js';

const listingHosts = ['facebook.com', 'instagram.com', 'linkedin.com', 'youtube.com', 'x.com', 'twitter.com',
  'google.com', 'wikipedia.org', 'justdial.com', 'indiamart.com', 'tradeindia.com', 'zoominfo.com', 'apollo.io', 'crunchbase.com'];
const trackingParameter = /^(?:utm_.+|gclid|fbclid|msclkid|yclid)$/i;

export function contactPagePriority(label) {
  const words = label.replace(/[_/-]/g, ' ');
  if (/\b(?:contact(?:s|us)?|reach us|enquir\w*|inquir\w*|sales|contato|contacto|kontakt)\b/i.test(words)) return 3;
  if (/\b(?:locations?|branches|offices?|support)\b/i.test(words)) return 2;
  if (/\b(?:about(?:us)?|company profile|who we are|brochure)\b/i.test(words)) return 1;
  return 0;
}

export function companyWebsiteCandidates(candidates) {
  const companies = new Map();
  for (const candidate of candidates) {
    const url = URL.parse(candidate.url);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
        isExcludedDomain(url.hostname, listingHosts) ||
        /(?:^|\/)(?:careers?|jobs|job-openings|vacancies|privacy|login|signin|register)(?:[./_-]|$)/i.test(url.pathname)) continue;
    const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (trackingParameter.test(key)) url.searchParams.delete(key);
    }
    const priority = contactPagePriority(url.pathname) * 2 + Number(url.pathname === '/');
    const previous = companies.get(host);
    if (!previous || priority > previous.priority) {
      companies.set(host, { priority, candidate: { ...candidate, url: url.href, official: candidate.official || previous?.candidate.official } });
    }
  }
  return [...companies.values()].map(({ candidate }) => candidate);
}
