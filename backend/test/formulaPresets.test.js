import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fillFormulaTemplate, readFormulaPresets, templateFields } from '../../frontend/src/components/formulaTemplates.js';
import { matchesFormulaAddress, matchesFormulaSite, parseSearchFormula } from '../src/services/searchFormula.js';
import { buildSearchPlan } from '../src/services/searchPlan.js';
import { searchWebsiteBatches, testSearch } from '../src/services/searchService.js';
import { config } from '../src/config.js';

const catalog = readFileSync(new URL('../../frontend/src/components/formula-presets.txt', import.meta.url), 'utf8');
const values = {
  KEYWORD: 'freight forwarder', CITY: 'Mumbai', STATE: 'Maharashtra', COUNTRY: 'India',
  DOMAIN: 'gmail.com', WEBSITE: 'https://www.harbour-freight.com', TLD: '.co.uk', COMPANY: 'Harbour Freight'
};

test('all 258 presets can be filled, parsed and normalized for both web-search providers', () => {
  const presets = readFormulaPresets(catalog);
  assert.equal(presets.length, 258);
  assert.equal(new Set(presets.map(({ template }) => template)).size, 258);
  assert.equal(new Set(presets.map(({ group }) => group)).size, 17);
  for (const { template } of presets) {
    const query = fillFormulaTemplate(template, values);
    assert.deepEqual(templateFields(query), [], template);
    const formula = parseSearchFormula(query);
    for (const provider of ['searxng', 'brave']) {
      const plan = buildSearchPlan(formula, formula, { provider });
      assert.ok(plan.queries.length > 0, `${provider} could not plan ${query}`);
    }
  }
});

test('preset filling handles structured fields, quoted values and unfinished formulas', () => {
  assert.equal(fillFormulaTemplate('[KEYWORD] [CITY] [COUNTRY] "[DOMAIN]"', values),
    '[freight forwarder] [Mumbai] [India] "gmail.com"');
  assert.equal(fillFormulaTemplate('site:[WEBSITE] "@[WEBSITE]"', values),
    'site:www.harbour-freight.com "@harbour-freight.com"');
  assert.equal(fillFormulaTemplate('"[COMPANY]"', { COMPANY: 'The "Good" Firm' }), '"The \\"Good\\" Firm"');
  assert.throws(() => fillFormulaTemplate('site:[WEBSITE]', { WEBSITE: 'file:///a' }), /public website URL/);
  assert.throws(() => fillFormulaTemplate('"[DOMAIN]"', { DOMAIN: 'gmail' }), /email domain/);
  assert.throws(() => fillFormulaTemplate('"[KEYWORD]" "[CITY]"', { KEYWORD: 'freight' }), /City/);
  assert.throws(() => parseSearchFormula('[KEYWORD] in [CITY] "[DOMAIN]"'), /Fill in the formula placeholders/);
});

test('bracketed geography, mailbox domain prefixes and site suffixes preserve their meaning', () => {
  const bracket = parseSearchFormula('[freight forwarder] [Mumbai] [India] "@gmail.com"');
  assert.equal(bracket.category, 'freight forwarder');
  assert.equal(bracket.city, 'Mumbai');
  assert.equal(bracket.country, 'India');
  assert.equal(parseSearchFormula('freight [Mumbai] [India] "gmail.com"').country, 'India');
  const { category, city, country } = bracket;
  const plan = buildSearchPlan({ category, city, country }, bracket, { provider: 'searxng' });
  assert.equal(plan.queries[0].query, '"freight forwarder" "Mumbai" "India" "@gmail.com"');
  assert.ok(matchesFormulaAddress('office@gmail.com', bracket));
  assert.equal(matchesFormulaAddress('office@notgmail.com', bracket), false);
  const scope = parseSearchFormula('freight site:.co.uk -site:student.example.co.uk');
  assert.ok(matchesFormulaSite(new URL('https://movers.example.co.uk/contact'), scope));
  assert.ok(!matchesFormulaSite(new URL('https://student.example.co.uk/contact'), scope));
  assert.ok(!matchesFormulaSite(new URL('https://movers.example.com/contact'), scope));
});

test('phrase wildcards match intervening words without accepting adjoining words', () => {
  const formula = parseSearchFormula('"freight * services" "Mumbai" "email"');
  const contact = text => matchesFormulaAddress('info@harbour.test', formula, {
    sourceUrl: 'https://harbour.test/contact', page: { text }
  });
  assert.equal(contact('Mumbai freight and customs services'), true);
  assert.equal(contact('Mumbai freight services'), true);
  assert.equal(contact('Mumbai freightforwarding services'), false);
  assert.equal(contact('Mumbai freight forwarding specialists'), false);
});

test('a specific website formula uses a crawl candidate without charging the search provider', async () => {
  const formula = parseSearchFormula('site:harbour-freight.com inurl:contact "info@"');
  const settings = { ...config, searchProvider: 'brave', braveSearchApiKey: '' };
  const websites = [{ url: 'https://harbour-freight.com/', official: false }];
  const preview = await testSearch(formula, formula, { settings });
  assert.deepEqual(preview.websites, websites);
  assert.equal(preview.query.directUrl, websites[0].url);
  const batches = [];
  for await (const batch of searchWebsiteBatches(formula, formula, { settings })) batches.push(batch);
  assert.deepEqual(batches, [websites]);
  assert.ok(matchesFormulaSite(new URL('https://harbour-freight.com'), formula));
  assert.ok(!matchesFormulaSite(new URL('https://other-business.test'), formula));
});
