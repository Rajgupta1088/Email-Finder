export const templateFieldLabels = {
  KEYWORD: 'Keyword', CITY: 'City', STATE: 'State or region', COUNTRY: 'Country',
  DOMAIN: 'Email domain', WEBSITE: 'Website', TLD: 'Domain suffix', COMPANY: 'Company name'
};

const placeholders = /\[(KEYWORD|CITY|STATE|COUNTRY|DOMAIN|WEBSITE|TLD|COMPANY)\]/g;
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function readFormulaPresets(text) {
  let group = '';
  return text.split(/\r?\n/).flatMap(line => {
    const template = line.trim();
    if (template.startsWith('## ')) group = template.slice(3);
    return template && !template.startsWith('## ') ? [{ group, template }] : [];
  });
}

export function templateFields(template) {
  return [...new Set([...template.matchAll(placeholders)].map(match => match[1]))];
}

function siteValue(raw, asMailboxDomain) {
  const url = URL.parse(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
      !domainPattern.test(url.hostname) || /^\d+(?:\.\d+){3}$/.test(url.hostname)) {
    throw new Error('Enter a website domain or a public website URL.');
  }
  const path = url.pathname === '/' || asMailboxDomain ? '' : url.pathname;
  return (asMailboxDomain ? url.hostname.replace(/^www\./, '') : url.hostname) + path;
}

export function fillFormulaTemplate(template, values) {
  const missing = templateFields(template).filter(key => !values[key]?.trim());
  if (missing.length) throw new Error(`Fill in ${missing.map(key => templateFieldLabels[key]).join(', ')}.`);
  const formula = template.replace(placeholders, (_placeholder, key, offset) => {
    const value = values[key].trim().replace(/\s+/g, ' ');
    const before = template.slice(0, offset);
    const quoted = (before.match(/"/g) || []).length % 2 === 1;
    switch (key) {
      case 'WEBSITE': return siteValue(value, before.endsWith('@'));
      case 'DOMAIN': {
        const domain = value.toLowerCase().replace(/^@/, '');
        if (!domainPattern.test(domain) || domain.length > 253) throw new Error('Enter an email domain such as gmail.com.');
        return domain;
      }
      case 'TLD': {
        const suffix = value.toLowerCase().replace(/^\./, '');
        if (!/^(?:[a-z0-9-]+\.)*[a-z]{2,63}$/.test(suffix) || suffix.length > 253) {
          throw new Error('Enter a domain suffix such as .in or .co.uk.');
        }
        return `.${suffix}`;
      }
      default:
        if (!quoted && /[\[\]]/.test(value)) throw new Error(`Remove square brackets from ${templateFieldLabels[key].toLowerCase()}.`);
        return quoted ? value.replace(/["\\]/g, '\\$&') : `[${value}]`;
    }
  });
  if (formula.length > 500) throw new Error('The filled formula exceeds 500 characters. Shorten the placeholder values.');
  return formula;
}
