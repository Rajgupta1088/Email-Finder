import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../src/config.js';
import { findFintechWebsites, fintechDirectorySupports } from '../src/services/fintechDirectory.js';
import { processSearchJob } from '../src/services/jobService.js';
import { searchWebsiteBatches } from '../src/services/searchService.js';
import { createSqliteStore } from '../src/services/sqliteStore.js';

const input = { mode: 'category', category: 'Fintech', country: 'India', city: '', targetEmails: 1000,
  targetBasis: 'published', scanAll: true, verificationRequired: true, emailType: 'business' };
const sheetUrl = 'https://docs.google.com/spreadsheets/d/example-member-list/edit?gid=0';
const settings = { ...config, searchProvider: 'wikidata', searchMaxRetries: 0 };

test('FACE discovery reads only company website cells from the public country-wide member list', async () => {
  const requests = [];
  const websites = await findFintechWebsites(input, {
    settings,
    fetchPage: async (url, options) => {
      requests.push(url);
      assert.equal(options.allowUrl('https://unrelated.test/'), false);
      if (url.endsWith('/membership/')) return { data: `<a href="${sheetUrl}">View all members</a>` };
      assert.equal(url, sheetUrl);
      return { data: `<table>
        <tr><th></th><td>Member Name</td><td>Website</td><td>Notes</td></tr>
        <tr><th>1</th><td>First</td><td>https://first.test/#contact</td><td>https://notes.test/</td></tr>
        <tr><th>2</th><td>First again</td><td>www.first.test/about</td></tr>
        <tr><th>3</th><td>Second</td><td>second.test</td></tr>
        <tr><th>4</th><td>Invalid</td><td>https://user@private.test/</td></tr>
        <tr><th>5</th><td>Missing</td><td>Not available</td></tr>
      </table>` };
    }
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(websites, [{ url: 'https://first.test/', official: true }, { url: 'https://second.test/', official: true }]);
  assert.equal(fintechDirectorySupports({ ...input, city: 'Mumbai' }), false);
  assert.equal(fintechDirectorySupports({ ...input, country: 'Australia' }), false);
});

test('India fintech Auto Finder saves directory results when Wikidata returns HTTP 429', async t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const job = store.createJob({ ...input, query: 'Fintech, India' });
  const company = 'https://first.test/';
  await processSearchJob(job._id, {
    store, settings,
    findBatches: (criteria, formula, runtime) => searchWebsiteBatches(criteria, formula, {
      ...runtime,
      schedule: new Map(),
      lookupFintech: async () => [{ url: company, official: true }],
      request: async () => { throw Object.assign(new Error('Fixture rate limit'), { response: { status: 429 } }); }
    }),
    crawl: async url => ({ failed: false, emails: [{ email: 'contact@first.test', sourceUrl: url }] }),
    verify: async () => new Map()
  });
  const saved = store.getJob(job._id);
  assert.equal(saved.status, 'partial');
  assert.equal(saved.execution.queries[0].query, 'FACE fintech member directory · India');
  assert.equal(saved.progress.phase, 'Some sources unavailable. Results saved');
  assert.ok(saved.execution.warnings.some(warning => warning.includes('rate-limited')));
  assert.deepEqual(store.exportEmails({ searchJobId: job._id }), ['contact@first.test']);
});
