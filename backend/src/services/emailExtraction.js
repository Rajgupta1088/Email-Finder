const emailPattern = /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+/g;

export function isAllowedEmail(email) {
  if (!/^[a-z0-9.!#$%&'*+/=?^`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(email)) return false;
  if (email.length > 254 || email.startsWith('.') || email.endsWith('.') ||
      email.includes('..') || /\.(png|jpe?g|gif|svg|webp|css|js)$/i.test(email)) return false;
  const [local, domain] = email.split('@');
  return Boolean(local && domain && local.length <= 64 && domain.includes('.') &&
    !local.endsWith('.') && !domain.startsWith('-') && !domain.endsWith('-') &&
    !/^(?:your[-_.]?email|email[-_.]?here|user[-_.]?name|name[-_.]?here|no[-_.]?reply|do[-_.]?not[-_.]?reply|test|sample|placeholder)$/i.test(local) &&
    !/(^|\.)(example\.(com|net|org)|domain\.com|email\.com|yourdomain\.com|invalid|localhost)$/i.test(domain));
}

export function extractEmails(text, { deduplicate = true } = {}) {
  const addresses = (String(text).match(emailPattern) || [])
    .map(email => email.replace(/[.,;:!?)}\]]+$/, '').toLowerCase())
    .filter(isAllowedEmail);
  return deduplicate ? [...new Set(addresses)] : addresses;
}

export function extractMailtoEmails(href) {
  if (!/^mailto:/i.test(href)) return [];
  try {
    return decodeURIComponent(href.slice(7).split('?')[0]).split(',').flatMap(recipient => {
      const email = recipient.trim().toLowerCase();
      return extractEmails(email).includes(email) ? [email] : [];
    });
  } catch {
    return [];
  }
}

const businessEntity = /^(?:Organization|Corporation|LocalBusiness|ProfessionalService|FinancialService|MedicalOrganization|Dentist|Store|Restaurant|Hotel|TravelAgency|AutoRepair|RealEstateAgent|LegalService|AccountingService|InsuranceAgency|EmploymentAgency)$/i;

export function extractStructuredBusinessEmails($, pageUrl) {
  const host = new URL(pageUrl).hostname.replace(/^www\./, '');
  const emails = new Set();
  for (const script of $('script[type="application/ld+json" i]').toArray()) {
    const text = $(script).text();
    if (text.length > 100_000) continue;
    let json;
    try { json = JSON.parse(text); } catch { continue; }
    const nodes = [json].flat();
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node['@graph'])) nodes.push(...node['@graph']);
      const types = [node['@type']].flat().filter(value => typeof value === 'string');
      if (!types.some(type => businessEntity.test(type.split(/[\/#]/).at(-1)))) continue;
      if (typeof node.url === 'string') {
        const site = URL.parse(node.url, pageUrl);
        if (!site || !['http:', 'https:'].includes(site.protocol) || site.hostname.replace(/^www\./, '') !== host) continue;
      }
      for (const contact of [node, ...[node.contactPoint].flat()]) {
        for (const value of [contact?.email].flat()) {
          if (typeof value !== 'string') continue;
          const address = value.trim().toLowerCase();
          if (isAllowedEmail(address)) emails.add(address);
          for (const email of extractMailtoEmails(address)) emails.add(email);
        }
      }
    }
  }
  return [...emails];
}
