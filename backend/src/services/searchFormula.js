import { countryCode } from './countryRegions.js';

export const searchOperators = ['site', 'inurl', 'intitle', 'intext', 'filetype', 'before', 'after'];
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const suffixes = new Set(['org', 'edu', 'gov']);
const tokens = /\s+|\[([^\[\]]*)\]|"((?:\\["\\]|[^"\\])*)"|([()])|([^\s"\[\]():]+:)|([^\s"\[\]()]+)/gyu;
export const normalizeDomain = value => value.toLowerCase().replace(/^[.@]/, '').replace(/\.$/, '');
export const isEmailDomain = value => domainPattern.test(value) && value.length <= 253;
export const quote = value => '"' + value.replace(/["\\]/g, '\\$&') + '"';
const clean = value => value.replace(/\s+/gu, ' ').trim();
const contactTerms = new Set(['email', 'contact', 'email address', 'contact us', 'contact details', 'contact information',
  'business enquiries', 'email us', 'head office', 'official website']);

function tokenize(input) {
  const result = [];
  let position = 0;
  while (position < input.length) {
    tokens.lastIndex = position;
    const match = tokens.exec(input);
    if (!match) throw new Error('Close each quoted phrase and bracketed location.');
    position = tokens.lastIndex;
    const [raw, location, phrase, group, operator, word] = match;
    if (!raw.trim()) continue;
    if (location !== undefined) result.push({ kind: 'location', value: clean(location) });
    else if (phrase !== undefined) result.push({ kind: 'phrase', value: clean(phrase.replace(/\\(["\\])/g, '$1')) });
    else if (group) result.push({ kind: group });
    else if (operator) result.push({ kind: 'operator', value: operator.slice(0, -1).toLowerCase() });
    else if (['AND', 'OR', 'NOT'].includes(word) || word === '-') result.push({ kind: word === '-' ? 'NOT' : word });
    else if (word.startsWith('-')) result.push({ kind: 'NOT' }, { kind: 'word', value: word.slice(1) });
    else result.push({ kind: 'word', value: word });
  }
  return result;
}

function operatorValue(field, token) {
  const value = token.value;
  if (['before', 'after'].includes(field)) {
    const date = Date.parse(value);
    if (!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(value) || !Number.isFinite(date) || !new Date(date).toISOString().startsWith(value)) {
      throw new Error(`Use a valid YYYY, YYYY-MM or YYYY-MM-DD date after ${field}:.`);
    }
  }
  if (field === 'site') {
    const [hostname] = value.split('/');
    const domain = normalizeDomain(hostname);
    if ((!isEmailDomain(domain) && !/^[a-z]{2,63}$/i.test(domain)) || !/^[.a-z0-9-]+(?:\/[^\s?#]*)?$/i.test(value)) {
      throw new Error('Use a domain, domain suffix or domain/path after site:.');
    }
  }
  if (field === 'filetype' && !/^[a-z0-9]{1,12}$/i.test(value)) throw new Error('Use a file extension after filetype:.');
  return { kind: 'operator', field, value, quoted: token.kind === 'phrase' };
}

export function parseSearchFormula(query) {
  const placeholders = [...new Set(query.match(/\[(?:KEYWORD|CITY|STATE|COUNTRY|DOMAIN|WEBSITE|TLD|COMPANY)\]/g))];
  if (placeholders.length) throw new Error(`Fill in the formula placeholders ${placeholders.join(', ')} before searching.`);
  const parts = tokenize(query.trim().replace(/[\u201c\u201d]/g, '"'));
  if (parts.some(token => token.value && /(?:^|\s)[!:]\S/u.test(token.value))) {
    throw new Error('Search-engine shortcuts are disabled. Use the configured provider and supported operators.');
  }
  let index = 0;
  let city = '';
  let country = '';
  const leadingBracket = parts[0]?.kind === 'location' &&
    (parts[1]?.kind === 'location' || (parts[1]?.value?.toLowerCase() === 'in' && parts[2]?.kind === 'location'));
  if (leadingBracket) parts[0].kind = 'phrase';
  const emailDomains = new Set();
  const excludedDomains = new Set();
  const topics = [];
  const rootTerms = [];
  const peek = () => parts[index]?.kind;

  function primary(depth, negated = false) {
    if (depth > 16) throw new Error('Use at most 16 nested conditions.');
    const token = parts[index++];
    if (token?.kind === 'NOT') return { kind: 'not', child: primary(depth + 1, !negated) };
    if (token?.kind === '(') {
      const child = expression(depth + 1, negated);
      if (peek() !== ')') throw new Error('Close each grouped condition with a parenthesis.');
      index += 1;
      return { kind: 'group', child };
    }
    if (!token?.value) throw new Error('Enter a term on each side of AND or OR, and inside each group.');
    if (token.kind === 'location' || (token.kind === 'word' && token.value.toLowerCase() === 'in' && peek() === 'location')) {
      const value = token.kind === 'location' ? token.value : parts[index++].value;
      if (negated || !/[\p{L}\p{N}]/u.test(value) || value.length > 100) throw new Error('Enter a location of up to 100 characters inside the brackets.');
      if (city || country) {
        if (!country && city && value.length <= 80 && (leadingBracket || countryCode(value))) country = value;
        else throw new Error('Use one location in square brackets, optionally followed by a country in brackets.');
      } else if (value.length > 2 && countryCode(value)) country = value;
      else city = value;
      return { kind: 'location', value };
    }
    if (token.kind === 'operator') {
      const field = token.value.replace(/^-/, '');
      if (!searchOperators.includes(field)) throw new Error(`Unsupported operator ${field}:.`);
      const value = parts[index++];
      if (!value?.value || !['word', 'phrase', 'location'].includes(value.kind)) throw new Error(`Enter a value after ${field}:.`);
      const node = operatorValue(field, value);
      return token.value.startsWith('-') ? { kind: 'not', child: node } : node;
    }
    const domain = normalizeDomain(token.value);
    if (negated && suffixes.has(domain)) {
      excludedDomains.add(domain);
      return { kind: 'suffix', value: domain };
    }
    if (isEmailDomain(domain) && !token.value.includes('*')) {
      if (!negated) emailDomains.add(domain);
      return { kind: 'domain', value: domain, atPrefix: token.value.startsWith('@') };
    }
    if (/^[\w.+%'-]+@(?:[\w.-]+\.[a-z]{2,})?$/i.test(token.value)) {
      return { kind: 'mailbox', value: token.value.toLowerCase() };
    }
    if (!negated && /[\p{L}\p{N}]/u.test(token.value)) {
      topics.push(token);
      if (depth === 0) rootTerms.push(token);
    }
    return token;
  }

  function conjunction(depth, negated) {
    const children = [primary(depth, negated)];
    const explicitJoins = [];
    while (peek() && !['OR', ')'].includes(peek())) {
      const explicit = peek() === 'AND';
      if (explicit) index += 1;
      const node = primary(depth, negated);
      const previous = children.at(-1);
      if (!explicit && node.kind === 'domain' && (previous.kind === 'domain' || previous.implicitDomains)) {
        children[children.length - 1] = { kind: 'or', implicitDomains: true, children: [...(previous.children || [previous]), node] };
      } else {
        explicitJoins.push(explicit);
        children.push(node);
      }
    }
    return children.length === 1 ? children[0] : { kind: 'and', children, explicitJoins };
  }

  function expression(depth, negated) {
    const children = [conjunction(depth, negated)];
    while (peek() === 'OR') {
      index += 1;
      children.push(conjunction(depth, negated));
    }
    return children.length === 1 ? children[0] : { kind: 'or', children };
  }

  if (!parts.length) throw new Error('Enter a topic or search operator.');
  const ast = expression(0, false);
  if (index !== parts.length) throw new Error('Check the parentheses around grouped conditions.');
  if (!topics.length && !parts.some(part => part.kind === 'operator' && !part.value.startsWith('-'))) throw new Error('Enter a topic or search operator.');
  const possibleCity = rootTerms[1]?.value || '';
  const inferredCity = !city && !country && possibleCity.length <= 100 &&
    rootTerms[0]?.kind === 'phrase' && rootTerms[1]?.kind === 'phrase' && !contactTerms.has(possibleCity.toLowerCase()) &&
    ast.kind === 'and' ? possibleCity : '';
  const countryTerm = inferredCity && rootTerms.slice(2).find(node => node.kind === 'phrase' &&
    node.value.length > 2 && node.value.length <= 80 && countryCode(node.value));
  country ||= countryTerm?.value || '';
  const subject = topics.filter(node => node !== countryTerm && (!inferredCity || node !== rootTerms[1]) &&
    (topics.length === 1 || !contactTerms.has(node.value.toLowerCase())));
  return {
    ast, category: subject.map(node => node.value).join(' ').slice(0, 100) || 'Custom formula',
    topicQuery: subject.map(node => node.kind === 'phrase' ? quote(node.value) : node.value).join(' '),
    city: city || inferredCity, country, emailDomains: [...emailDomains], excludedDomains: [...excludedDomains]
  };
}

export function directWebsiteForFormula(formula) {
  if (!formula) return '';
  const clauses = formula.ast.kind === 'and' ? formula.ast.children : [formula.ast];
  const [site, ...terms] = clauses;
  if (site.kind !== 'operator' || site.field !== 'site' || site.value.startsWith('.')) return '';
  const hostname = site.value.split('/')[0];
  if (!isEmailDomain(hostname) || /^\d+(?:\.\d+){3}$/.test(hostname) || /\.(?:localhost|local|internal)$/i.test(hostname)) return '';
  if (terms.some(term => !['operator', 'domain', 'mailbox', 'not'].includes(term.kind) &&
    !(['word', 'phrase'].includes(term.kind) && contactTerms.has(term.value.toLowerCase())))) return '';
  return URL.parse(`https://${site.value}`)?.href || '';
}

export function formulaContactPaths(formula) {
  const paths = new Set();
  function visit(node) {
    if (node.kind === 'and' || node.kind === 'or') node.children.forEach(visit);
    if (node.kind === 'group') visit(node.child);
    if (node.kind === 'operator' && node.field === 'inurl' && /^\/?[a-z][a-z0-9._-]{0,59}\/?$/i.test(node.value)) {
      paths.add(`/${node.value.replace(/^\//, '')}`);
    }
  }
  if (formula) visit(formula.ast);
  return [...paths];
}

export function isExcludedDomain(hostname, domains) {
  const name = normalizeDomain(hostname);
  const labels = name.split('.');
  return domains.some(domain => domain.includes('.') ? name === domain || name.endsWith(`.${domain}`) :
    labels.at(-1) === domain || (labels.length > 2 && /^[a-z]{2}$/.test(labels.at(-1)) && labels.at(-2) === domain));
}

function combine(kind, children) {
  const decisive = kind === 'or';
  if (children.includes(decisive)) return decisive;
  return children.includes(undefined) ? undefined : !decisive;
}

function hasTerm(text, term) {
  const haystack = text.toLowerCase();
  if (!term.includes('*')) return haystack.includes(term.toLowerCase());
  const wordWildcard = /\s\*+\s/u.test(term);
  const [first, ...literals] = term.toLowerCase().split(wordWildcard ? /\s+\*+\s+/u : /\*+/u).filter(Boolean);
  if (!first) return false;
  let start = haystack.indexOf(first);
  while (start !== -1) {
    let end = start + first.length;
    const matched = literals.every(literal => {
      const span = haystack.slice(end, end + 80 + literal.length);
      const nextLiteral = wordWildcard ? ` ${literal}` : literal;
      const position = span.indexOf(nextLiteral);
      if (position < 0 || (wordWildcard ? !/^\s/u.test(span) : /\s/u.test(span.slice(0, position)))) return false;
      end += position + nextLiteral.length;
      return true;
    });
    if (matched) return true;
    start = haystack.indexOf(first, start + 1);
  }
  return false;
}

function hasSourceFilter(node) {
  if (['and', 'or'].includes(node.kind)) return node.children.some(hasSourceFilter);
  if (['group', 'not'].includes(node.kind)) return hasSourceFilter(node.child);
  return ['operator', 'domain', 'mailbox', 'suffix'].includes(node.kind) || node.value.includes('*');
}

function evaluate(node, context, negative = false, strict = false) {
  const { email, source, page, websiteStage } = context;
  switch (node.kind) {
    case 'and': case 'or': {
      const mixed = node.kind === 'or' && node.children.some(hasSourceFilter);
      return combine(node.kind, node.children.map(child => evaluate(child, context, negative, strict || mixed)));
    }
    case 'group': return evaluate(node.child, context, negative, strict);
    case 'not': {
      const result = evaluate(node.child, context, !negative, strict);
      return result === undefined ? undefined : !result;
    }
    case 'domain': return email ? email.split('@').at(-1) === node.value : undefined;
    case 'suffix': return [source?.hostname, email?.split('@').at(-1)].some(host => host && isExcludedDomain(host, [node.value])) || (source && email ? false : undefined);
    case 'mailbox': return email ? node.value.endsWith('@') ? email.startsWith(node.value) : email === node.value : undefined;
    case 'operator': {
      if (node.field === 'site' && source) {
        const slash = node.value.indexOf('/');
        const host = slash < 0 ? node.value : node.value.slice(0, slash);
        const name = normalizeDomain(source.hostname);
        const domain = normalizeDomain(host);
        const hostMatches = name === domain || name.endsWith(`.${domain}`);
        const path = slash < 0 ? '/' : node.value.slice(slash).replace(/\/$/, '') || '/';
        return hostMatches && (path === '/' || (websiteStage && !negative) ||
          source.pathname === path || source.pathname.startsWith(`${path}/`));
      }
      if (node.field === 'inurl' && source && !websiteStage) return hasTerm(source.href, node.value);
      if (node.field === 'filetype' && page) {
        return source.pathname.toLowerCase().endsWith(`.${node.value.toLowerCase()}`) || (node.value.toLowerCase() === 'pdf' && page.type === 'pdf');
      }
      if (node.field === 'intitle' && page) return hasTerm(page.title || '', node.value);
      if (node.field === 'intext' && page) return hasTerm(page.text || '', node.value);
      if (['before', 'after'].includes(node.field) && page) {
        const date = Date.parse(page.publishedAt);
        if (!Number.isFinite(date)) return false;
        return node.field === 'before' ? date < Date.parse(node.value) : date > Date.parse(node.value);
      }
      return undefined;
    }
    case 'word': case 'phrase': case 'location':
      return (negative || strict || node.value.includes('*')) && page ?
        hasTerm([page.title, page.text, source?.hostname].filter(Boolean).join(' '), node.value) : undefined;
    default: return undefined;
  }
}

export function matchesFormulaAddress(email, formula, { sourceUrl, page, emailDomains = [] } = {}) {
  const address = email.toLowerCase();
  if (emailDomains.length && !emailDomains.includes(address.split('@').at(-1))) return false;
  if (!formula) return true;
  return evaluate(formula.ast, { email: address, source: sourceUrl ? URL.parse(sourceUrl) : undefined, page }) !== false;
}

export function matchesFormulaSite(source, formula) {
  return !formula || evaluate(formula.ast, { source, websiteStage: true }) !== false;
}
