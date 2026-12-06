import { config } from '../config.js';
import { quote } from './searchFormula.js';
import { countryCode } from './countryRegions.js';

export const strategyLabels = {
  exact: 'Exact search', synonyms: 'Industry variations', location: 'Location', domains: 'Email domains',
  roles: 'Public business mailboxes', official: 'Official websites', contact: 'Contact pages',
  about: 'About and services', directory: 'Business directories', social: 'Public business profiles',
  pdf: 'Brochures and PDFs', country: 'Country domains', negative: 'Negative keyword search'
};

const industryAliases = {
  care: ['healthcare', 'care providers'],
  logistics: ['freight forwarding', 'shipping services', 'supply chain'],
  accounting: ['bookkeeping', 'accountancy'],
  construction: ['building contractors', 'construction services'],
  software: ['software development', 'technology services'],
  hospitality: ['lodging', 'hotel services'],
  manufacturing: ['industrial production', 'manufacturers'],
  dentistry: ['dental clinics', 'dental practice'],
  fintech: ['financial technology companies', 'digital payment providers', 'digital lending platforms']
};
let customAliases = {};
try {
  const parsed = JSON.parse(config.searchSynonyms);
  if (parsed && typeof parsed === 'object') customAliases = parsed;
} catch {
  // Keep the built-in and generic variations when optional configuration is malformed.
}

function render(node, provider, local, replacement, broadDomains, negative = false) {
  const wikidata = provider === 'wikidata';
  switch (node.kind) {
    case 'and': case 'or': {
      const items = node.children.map(child => render(child, provider, local, replacement, broadDomains, negative));
      if (node.kind === 'or' && items.some(item => !item)) return '';
      const joined = node.kind === 'or' ? items.filter(Boolean).join(' OR ') : items.reduce((query, item, index) => {
        if (!item) return query;
        return query ? query + (items[index - 1] && node.explicitJoins?.[index - 1] ? ' AND ' : ' ') + item : item;
      }, '');
      return node.implicitDomains && joined ? `(${joined})` : joined;
    }
    case 'group': {
      const value = render(node.child, provider, local, replacement, broadDomains, negative);
      return value ? `(${value})` : '';
    }
    case 'not': {
      const value = render(node.child, provider, local, replacement, broadDomains, !negative);
      return value ? (wikidata || node.child.kind === 'group' ? `NOT ${value}` : `-${value}`) : '';
    }
    case 'domain': case 'mailbox':
      if (wikidata || (broadDomains && !negative)) {
        local.add('email domain and mailbox conditions');
        return '';
      }
      return quote(node.atPrefix ? `@${node.value}` : node.value);
    case 'suffix':
      local.add('domain suffix exclusions');
      return wikidata ? '' : `site:${node.value}`;
    case 'operator': {
      const { field, value, quoted } = node;
      if (wikidata || (provider === 'brave' && ['inurl', 'before', 'after'].includes(field))) {
        local.add(`${field}:`);
        return '';
      }
      const name = provider === 'brave' && field === 'intext' ? 'inbody' : field;
      const argument = provider === 'brave' && field === 'site' ? value.replace(/^\./, '') : value;
      return `${name}:${quoted ? quote(argument) : argument}`;
    }
    case 'location': return quote(node.value);
    case 'phrase': case 'word': {
      if (replacement?.node === node) return quote(replacement.value);
      // Providers differ in wildcard semantics. Search on the literal prefix and check the pattern on the page.
      if (node.value.includes('*') && ['wikidata', 'brave'].includes(provider)) {
        local.add('wildcard conditions');
        if (negative) return '';
        const term = node.value.split(/\*+/).map(part => part.trim()).find(Boolean);
        return term ? quote(term) : '';
      }
      return node.kind === 'phrase' ? quote(node.value) : node.value;
    }
    default: return '';
  }
}

function onlyOperators(node) {
  if (node.kind === 'and' || node.kind === 'or') return node.children.every(onlyOperators);
  if (node.kind === 'group' || node.kind === 'not') return onlyOperators(node.child);
  return !['word', 'phrase', 'location'].includes(node.kind);
}

function replaceableTerm(ast) {
  if (['word', 'phrase'].includes(ast.kind)) return ast;
  return ast.kind === 'and' ? ast.children.find(node => ['word', 'phrase'].includes(node.kind)) : undefined;
}

export function buildSearchPlan(input, formula, { provider = config.searchProvider, maxQueries = config.searchMaxQueries } = {}) {
  const category = input.category?.trim() || '';
  const city = input.city || formula?.city || '';
  const state = input.state?.trim() || '';
  const country = input.country?.trim() || formula?.country || '';
  const code = countryCode(country);
  const domains = [...new Set([...(input.emailDomains || []), ...(formula?.emailDomains || []),
    ...(input.emailType === 'gmail' && !formula ? ['gmail.com'] : [])])];
  const enabled = input.strategies?.length ? new Set(input.strategies) : new Set(Object.keys(strategyLabels));
  const local = new Set();
  const items = new Map();
  const rootOr = formula?.ast.kind === 'or' && !formula.ast.implicitDomains;
  const wrap = value => rootOr && value ? `(${value})` : value;
  const extraLocation = [city && !formula?.city ? city : '', state, country.toLowerCase() !== formula?.country?.toLowerCase() ? country : '']
    .filter(Boolean).map(quote).join(' ');
  const normalized = formula ? render(formula.ast, 'canonical', new Set()) : quote(category);
  const expression = formula ? render(formula.ast, provider, local) : normalized;
  const expanded = formula ? render(formula.ast, provider, local, undefined, true) : expression;
  const unsupported = formula && provider === 'wikidata' && (onlyOperators(formula.ast) || !expression);
  const selectedDomains = input.emailDomains?.length ? `(${input.emailDomains.map(quote).join(' OR ')})` : '';
  const countrySite = code === 'gb' ? 'uk' : code;
  const semanticSearch = provider === 'exa' && input.mode === 'category';

  function add(strategy, terms, suffix = '') {
    if (!enabled.has(strategy) || !terms || unsupported) return;
    const query = semanticSearch ? `${terms} in ${[...new Set([city, state, country].filter(Boolean))].join(', ')}, ${suffix}` :
      [wrap(terms), extraLocation, suffix].filter(Boolean).join(' ');
    if (provider === 'searxng' && /(?:^|\s)[!:]\S/u.test(query)) return;
    const providerQuery = provider === 'wikidata' ? `(${query}) haswbstatement:P856` : query;
    if (!items.has(providerQuery)) items.set(providerQuery, { strategy, query, providerQuery });
  }

  if (semanticSearch) {
    add('exact', category, 'official company websites');
    add('contact', category, 'company contact and sales pages');
    add('location', category, 'companies with an office or local branch');
    add('about', category, 'service providers and their company homepages');
    add('directory', category, 'official sites for companies active in local trade associations');
  } else {
    add('exact', expression, provider === 'wikidata' ? '' : selectedDomains);
    add('official', expanded, provider === 'wikidata' ? '' : 'official website');
    add('contact', expanded, provider === 'wikidata' ? '' : 'contact email');
    add('about', expanded, provider === 'wikidata' ? '' : '(about OR services OR company)');
    if (city) add('location', expanded, provider === 'wikidata' ? '' : 'local businesses');
    add('roles', expanded, provider === 'wikidata' ? '' : '("info@" OR "contact@" OR "sales@" OR "office@")');
    add('directory', expanded, provider === 'wikidata' ? '' : '(business directory OR association OR member directory)');
    add('social', expanded, provider === 'wikidata' ? '' : '(site:linkedin.com/company OR site:facebook.com OR site:instagram.com)');
    add('pdf', expanded, provider === 'wikidata' ? '' : 'filetype:pdf (brochure OR "company profile")');
    if (countrySite && provider !== 'wikidata') add('country', expanded, `site:${countrySite}`);
    if (provider !== 'wikidata') {
      for (const domain of domains) add('domains', expanded, quote(domain));
      if (domains.length > 1) add('domains', expanded, `(${domains.map(quote).join(' OR ')})`);
      add('negative', expanded, '-jobs -careers -vacancies -sample');
    }
  }

  const aliases = [customAliases[category.toLowerCase()], industryAliases[category.toLowerCase()]]
    .flatMap(value => Array.isArray(value) ? value : [])
    .filter(value => typeof value === 'string' && value.trim() && value.length <= 100);
  const shortCategory = category.replace(/\s+(?:companies|services|providers|businesses|firms|agencies)$/i, '');
  if (shortCategory !== category) aliases.push(shortCategory);
  else aliases.push(`${category} services`, `${category} companies`);
  const subject = formula && replaceableTerm(formula.ast);
  for (const alias of aliases.slice(0, 5)) {
    if (formula && !subject) break;
    const variation = semanticSearch ? alias : formula ? render(formula.ast, provider, local, { node: subject, value: alias }, true) : quote(alias);
    add('synonyms', variation, semanticSearch ? 'official company websites' : '');
  }

  const total = items.size;
  const queries = [...items.values()].slice(0, maxQueries);
  const warnings = [];
  if (provider === 'wikidata' && formula) warnings.push('Wikidata has limited support for formula search operators.');
  if (provider === 'searxng') warnings.push('SearXNG operator support depends on the engines enabled by your administrator.');
  if (local.size) warnings.push(`Checked against discovered sources or addresses when available: ${[...local].join(', ')}.`);
  if (total > queries.length) warnings.push(`The query budget includes the first ${queries.length} of ${total} variations.`);
  return {
    provider, normalized, queries, warnings, truncated: total > queries.length,
    unsupported: unsupported ? 'Wikidata needs searchable business or location terms. Use an authorized web-search provider for this formula.' :
      !queries.length ? 'No selected strategies produced a query for the configured provider.' : ''
  };
}
