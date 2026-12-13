import test from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { config } from '../src/config.js';
import { crawlWebsite, extractEmails, fetchPublicPage, relevantBusinessEmail } from '../src/services/crawlerService.js';
import { buildQueries } from '../src/services/searchService.js';
import { resolvePublicUrl } from '../src/services/safeHttp.js';

test('a long robots crawl delay keeps its exclusion without holding a search worker', async t => {
  t.mock.method(axios, 'get', async url => ({ status: 200, headers: {}, data:
    url.endsWith('/robots.txt') ? 'User-agent: *\nCrawl-delay: 600' : 'Public business page' }));
  t.mock.property(config, 'crawlDomainDelayMs', 0);
  const origin = 'https://8.8.8.8';
  const first = await fetchPublicPage(origin);
  assert.equal(first.data, 'Public business page');
  await assert.rejects(fetchPublicPage(`${origin}/contact`), /requires a longer interval/);
  assert.equal(axios.get.mock.callCount(), 2);
});

test('a stalled robots request releases the page deadline and prevents page access', async t => {
  let robotsSignal;
  t.mock.property(config, 'crawlTimeoutMs', 75);
  t.mock.method(axios, 'get', (url, { signal }) => {
    assert.ok(url.endsWith('/robots.txt'));
    robotsSignal = signal;
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  await assert.rejects(fetchPublicPage('https://8.8.4.4/', { timeoutMs: 15 }), /request timed out/);
  assert.equal(await fetchPublicPage('https://8.8.4.4/contact', { timeoutMs: 200 }), null);
  assert.equal(robotsSignal.aborted, true);
  assert.equal(axios.get.mock.callCount(), 1);
});

test('extractEmails normalizes, filters invalid values, and removes duplicates', async () => {
  assert.deepEqual(extractEmails('Contact INFO@Company.test or info@company.test, user@example.org, name-here@company.test, invalid @x'), [
    'info@company.test'
  ]);
});

test('buildQueries combines category and optional location into relevant searches', () => {
  const queries = buildQueries({ category: 'Dental Clinics', country: 'USA', city: 'Belleville' });
  assert.ok(queries.length > 4);
  assert.ok(queries[0].includes('"Belleville" "USA"'));
  assert.ok(queries.some(query => query.includes('contact email')));
});

test('crawling accepts public contact mailboxes and follows same-site contact pages', async () => {
  const pages = new Map([
    ['https://business.test/', '<a href="/reach-us">Contact us</a><a href="https://other.test/contact">Other contact</a>'],
    ['https://business.test/reach-us', '<p>info@business.test</p><a href="mailto:sales@business.test?bcc=other@business.test">Email sales</a><p hidden>hidden@business.test</p>']
  ]);
  const visited = [];
  const result = await crawlWebsite('https://business.test', {
    async fetchPage(url) {
      visited.push(url);
      return { data: pages.get(url) || '', finalUrl: url, headers: { 'content-type': 'text/html' } };
    }
  });
  assert.equal(visited[1], 'https://business.test/reach-us');
  assert.ok(visited.every(url => url.startsWith('https://business.test/')));
  assert.deepEqual(result.emails, [
    { email: 'info@business.test', sourceUrl: visited[1] },
    { email: 'sales@business.test', sourceUrl: visited[1] }
  ]);
});

test('Auto Finder prioritizes sales pages and reads a site’s published structured business contacts', async () => {
  const origin = 'https://research-business.test';
  const pages = new Map([
    [`${origin}/`, `<a href="/services">Services</a><a href="/work-with-us">Sales enquiries</a>
      <script type="application/ld+json">{"@graph":[
        {"@type":"Organization","url":"https://research-business.test/","contactPoint":{"@type":"ContactPoint","email":"info@research-business.test"}},
        {"@type":"Organization","url":"https://unrelated.test/","email":"info@unrelated.test"},
        {"@type":"Person","email":"private@research-business.test"}]}</script>`],
    [`${origin}/work-with-us`, '<a href="mailto:sales@research-business.test">Email Sales</a>']
  ]);
  const visited = [];
  const result = await crawlWebsite(origin, {
    businessResearch: true,
    fetchPage: async url => {
      visited.push(url);
      return { data: pages.get(url) || '', headers: { 'content-type': 'text/html' } };
    }
  });
  assert.deepEqual(visited.slice(0, 2), [`${origin}/`, `${origin}/work-with-us`]);
  assert.deepEqual(result.emails, [
    { email: 'info@research-business.test', sourceUrl: `${origin}/` },
    { email: 'sales@research-business.test', sourceUrl: `${origin}/work-with-us` }
  ]);
});

test('crawling starts at the exact result path and honors page-level opt-outs', async () => {
  const origin = 'https://business.test';
  const url = `${origin}/locations/contact-us`;
  const visited = [];
  const result = await crawlWebsite(url, {
    async fetchPage(page) {
      visited.push(page);
      const data = page === url ? '<a href="mailto:info@business.test">Contact</a><a href="/about" rel="nofollow">About</a>' :
        '<meta name="robots" content="noindex"><p>private@business.test</p>';
      return { data, headers: { 'content-type': 'text/html' } };
    }
  });
  assert.equal(visited[0], url);
  assert.deepEqual(result.emails, [{ email: 'info@business.test', sourceUrl: url }]);
  assert.equal(relevantBusinessEmail('privatename@gmail.com', `${origin}/blog`), false);
  assert.equal(relevantBusinessEmail('contact@gmail.com', url), true);
  assert.equal(relevantBusinessEmail('info.delhi@business-mail.test', `${origin}/contacts/`), true);
});

test('bounded PDF text extraction keeps its original public source URL', async () => {
  const body = 'BT /F1 12 Tf 15 50 Td (Contact info@business.test) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n ').join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const url = 'https://business.test/company-profile.pdf';
  const result = await crawlWebsite(url, {
    fetchPage: async () => ({ data: Buffer.from(pdf), headers: { 'content-type': 'application/pdf' } })
  });
  assert.equal(result.attempts, 1);
  assert.deepEqual(result.emails, [{ email: 'info@business.test', sourceUrl: url }]);
});

test('a linked terms page that prohibits scraping blocks contact collection', async () => {
  const origin = 'https://terms-fixture.test';
  const visited = [];
  const reported = [];
  const result = await crawlWebsite(origin, {
    onPageContacts: contacts => reported.push(...contacts),
    async fetchPage(url, options) {
      visited.push(url);
      const data = url.endsWith('/terms') ?
        '<p>You must not use scripts for automated collection or scraping.</p>' :
        '<a href="mailto:info@terms-fixture.test">Email</a><footer><a href="/terms">Terms of Use</a></footer>';
      if (url.endsWith('/terms')) assert.equal(options.policyPage, true);
      return { data, headers: { 'content-type': 'text/html' } };
    }
  });
  assert.deepEqual(visited, [`${origin}/`, `${origin}/terms`]);
  assert.deepEqual(result.emails, []);
  assert.deepEqual(reported, []);
});

test('resolvePublicUrl rejects local and private destinations', async () => {
  await assert.rejects(resolvePublicUrl('http://127.0.0.1'), /Private or local destinations/);
  await assert.rejects(resolvePublicUrl('http://[::1]'), /Private or local destinations/);
  await assert.rejects(resolvePublicUrl('http://[2001:db8::1]'), /Private or local destinations/);
  await assert.rejects(resolvePublicUrl('http://localhost'), /Private or local destinations/);
  await assert.rejects(resolvePublicUrl('file:///etc/passwd'), /Only public HTTP\(S\) URLs/);
  for (const host of ['192.0.0.8', '192.0.2.1', '192.88.99.1', '198.51.100.1', '203.0.113.1']) {
    await assert.rejects(resolvePublicUrl(`http://${host}`), /Private or local destinations/);
  }
  assert.equal((await resolvePublicUrl('https://192.0.33.71')).address, '192.0.33.71');
});
