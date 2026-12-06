import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchFormula, isExcludedDomain, matchesFormulaAddress, matchesFormulaSite } from '../src/services/searchFormula.js';
import { buildSearchPlan } from '../src/services/searchPlan.js';

const formulas = [
  'logistics in [Mumbai] "gmail.com" -org -edu -gov',
  '"logistics" "Mumbai" ("info@" OR "contact@")',
  '"logistics" "Mumbai" inurl:contact'
];
const plan = (query, provider = 'searxng', options = {}) => {
  const formula = parseSearchFormula(query);
  return buildSearchPlan({ category: formula.category, city: formula.city, country: 'India', ...options }, formula, { provider });
};

test('the three requested sample formulas preserve phrasing, groups and operators', () => {
  const [domains, roles, urls] = formulas.map(query => plan(query).queries[0].providerQuery);
  assert.match(domains, /logistics "Mumbai" "gmail.com" -site:org -site:edu -site:gov/);
  assert.match(roles, /"logistics" "Mumbai" \("info@" OR "contact@"\)/);
  assert.match(urls, /"logistics" "Mumbai" inurl:contact/);
  assert.equal(parseSearchFormula(formulas[0]).city, 'Mumbai');
  assert.equal(parseSearchFormula(formulas[1]).city, 'Mumbai');
  assert.equal(parseSearchFormula('logistics [Mumbai] "gmail.com"').city, 'Mumbai');
  assert.equal(parseSearchFormula('"logistics" "Mumbai" "gmail.com"').city, 'Mumbai');
});

test('AND, OR, quotes, exclusions and advanced operators survive normalization', () => {
  const formula = '(dentist OR "dental clinic") AND "Melbourne" site:au -site:school.edu.au inurl:contact intitle:"About us" intext:office filetype:pdf after:2020 before:2026 clinic* -jobs';
  const exact = plan(formula).queries[0].providerQuery;
  assert.ok(exact.startsWith('(dentist OR "dental clinic") AND "Melbourne"'));
  for (const operator of ['site:au', '-site:school.edu.au', 'inurl:contact', 'intitle:"About us"', 'intext:office', 'filetype:pdf', 'after:2020', 'before:2026', 'clinic*', '-jobs']) {
    assert.ok(exact.includes(operator));
  }
  const brave = plan(formula, 'brave');
  assert.match(brave.queries[0].providerQuery, /inbody:office/);
  assert.ok(brave.warnings.some(warning => warning.includes('inurl:') && warning.includes('wildcard')));
  const wikidata = plan(formula, 'wikidata');
  assert.ok(wikidata.queries[0].providerQuery.endsWith('haswbstatement:P856'));
  assert.match(wikidata.queries[0].providerQuery, /dentist OR "dental clinic"/);
  assert.ok(plan('site:au', 'wikidata').unsupported);
});

test('source and address domain conditions preserve OR, AND and suffix semantics', () => {
  const [domains, roles, urls] = formulas.map(parseSearchFormula);
  const sourceUrl = 'https://freight.com/contact';
  assert.equal(matchesFormulaAddress('CONTACT@GMAIL.COM', domains, { sourceUrl }), true);
  assert.equal(matchesFormulaAddress('contact@notgmail.com', domains, { sourceUrl }), false);
  assert.equal(matchesFormulaAddress('contact@gmail.com', domains, { sourceUrl: 'https://school.edu.au/contact' }), false);
  assert.equal(isExcludedDomain('org.business.com', domains.excludedDomains), false);
  assert.equal(matchesFormulaSite(new URL('https://business.gov.in'), domains), false);
  assert.equal(matchesFormulaAddress('info@freight.com', roles, { sourceUrl }), true);
  assert.equal(matchesFormulaAddress('sales@freight.com', roles, { sourceUrl }), false);
  assert.equal(matchesFormulaAddress('info@freight.com', urls, { sourceUrl }), true);
  assert.equal(matchesFormulaAddress('info@freight.com', urls, { sourceUrl: 'https://freight.com/about' }), false);
  assert.equal(matchesFormulaAddress('info@outlook.com', parseSearchFormula('logistics "gmail.com" "outlook.com"'), { sourceUrl }), true);
  assert.equal(matchesFormulaAddress('info@outlook.com', parseSearchFormula('logistics "gmail.com" AND "outlook.com"'), { sourceUrl }), false);
  assert.equal(matchesFormulaAddress('info@outlook.com', parseSearchFormula('logistics ("gmail.com" OR "outlook.com")'), { sourceUrl, emailDomains: ['gmail.com'] }), false);
  assert.equal(matchesFormulaAddress('office@foo.org', parseSearchFormula('care -site:foo.org'), { sourceUrl }), true);
});

test('wildcards, dates, negative terms and grouped source alternatives filter crawled content', () => {
  const formula = parseSearchFormula('dental (inurl:contact OR filetype:pdf) after:2020 intext:"call us" clinic* -jobs');
  const result = { sourceUrl: 'https://dental.com/contact', page: { type: 'html', text: 'Our clinics. Call us', publishedAt: '2024-01-01' } };
  assert.equal(matchesFormulaAddress('info@dental.com', formula, result), true);
  assert.equal(matchesFormulaAddress('info@dental.com', formula, { ...result, page: { ...result.page, text: 'Clinics, jobs. Call us' } }), false);
  assert.equal(matchesFormulaAddress('info@dental.com', formula, { ...result, page: { ...result.page, publishedAt: undefined } }), false);
  assert.equal(matchesFormulaAddress('info@dental.com', formula, { ...result, sourceUrl: 'https://dental.com/brochure.pdf', page: { ...result.page, type: 'pdf' } }), true);
});

test('strategy selection expands industries and country domains without a fixed search city', () => {
  const result = buildSearchPlan({ category: 'Ceramic Studios', city: 'Osaka', country: 'Japan', emailDomains: ['gmail.com', 'outlook.com'] }, null, { provider: 'brave' });
  const fullQuery = result.queries.map(query => query.providerQuery).join('\n');
  for (const value of ['"Osaka"', '"Japan"', 'site:jp', 'filetype:pdf', 'company profile', 'contact email', 'directory', 'linkedin.com/company', 'info@', 'gmail.com', 'outlook.com']) assert.ok(fullQuery.includes(value), value);
  assert.ok(result.queries.some(query => query.strategy === 'synonyms'));
  const limited = buildSearchPlan({ category: 'Florists', country: 'United Kingdom', strategies: ['country'] }, null, { provider: 'brave' });
  assert.deepEqual(limited.queries.map(query => query.strategy), ['country']);
  assert.match(limited.queries[0].providerQuery, /site:uk/);
});

test('rejects malformed formulas, invalid dates and provider overrides', () => {
  for (const [value, error] of [
    ['care in [Belleville "gmail.com"', /Close each/], ['care [Belleville] [Toronto]', /one location/],
    ['"gmail.com" -org', /topic/], ['care (shops OR clinics', /parenthesis/], ['care AND', /term/],
    ['care after:2025-02-31', /valid/], ['care fake:thing', /Unsupported/], ['care !google', /shortcuts/]
  ]) assert.throws(() => parseSearchFormula(value), error);
});
