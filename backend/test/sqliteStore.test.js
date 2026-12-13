import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteStore } from '../src/services/sqliteStore.js';

test('legacy SQLite emails keep their source links when owner-scoped uniqueness is installed', t => {
  const directory = mkdtempSync(join(tmpdir(), 'finder-owner-migration-'));
  const file = join(directory, 'test.sqlite');
  const legacy = new DatabaseSync(file);
  const input = { category: 'Logistics', query: 'Logistics, India', country: 'India', city: '', targetEmails: 50 };
  const email = { ...input, _id: 'legacy-email', email: 'sales@company.test', normalizedEmail: 'sales@company.test',
    emailType: 'business', sourceUrl: 'https://legacy.test/', discoveredAt: '2026-01-01T00:00:00.000Z' };
  legacy.exec(`CREATE TABLE jobs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, document TEXT NOT NULL);
    CREATE TABLE emails (id TEXT PRIMARY KEY, address TEXT NOT NULL UNIQUE, type TEXT NOT NULL, discovered_at TEXT NOT NULL, document TEXT NOT NULL);
    CREATE TABLE sources (email_id TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id), url TEXT NOT NULL, location TEXT, PRIMARY KEY(email_id, job_id, url));`);
  legacy.prepare('INSERT INTO jobs VALUES (?, ?, ?)').run('legacy-job', email.discoveredAt, JSON.stringify({ ...input, _id: 'legacy-job', status: 'partial' }));
  legacy.prepare('INSERT INTO emails VALUES (?, ?, ?, ?, ?)').run(email._id, email.normalizedEmail, email.emailType, email.discoveredAt, JSON.stringify(email));
  legacy.prepare('INSERT INTO sources VALUES (?, ?, ?, ?)').run(email._id, 'legacy-job', email.sourceUrl, null);
  legacy.close();

  const store = createSqliteStore(DatabaseSync, file);
  t.after(() => { store.close(); rmSync(file, { force: true }); rmdirSync(directory); });
  assert.deepEqual(store.exportEmails({ searchJobId: 'legacy-job', ownerId: null }), [email.normalizedEmail]);
  const user = store.createJob({ ...input, ownerId: 'personal-account' });
  store.saveEmail({ ...email, ownerId: user.ownerId, sourceUrl: 'https://personal.test/' }, user._id);
  assert.equal(store.listEmails({ ownerId: user.ownerId, page: 1, limit: 10 }).emails[0].sourceUrl, 'https://personal.test/');
  assert.equal(store.listEmails({ page: 1, limit: 10 }).total, 2);
});

test('local storage preserves jobs and deduplicates email results across restarts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'email-finder-'));
  const file = join(directory, 'test.sqlite');
  let store = createSqliteStore(DatabaseSync, file);
  try {
    const input = { category: 'Logistics', country: 'India', city: '', query: 'Logistics, India', targetEmails: 50, emailType: 'all' };
    const first = store.createJob(input);
    const second = store.createJob(input);
    const { category, city, country } = input;
    const record = {
      email: 'contact@business.test', normalizedEmail: 'contact@business.test',
      emailType: 'business', sourceUrl: 'https://business.test/contact', category, city, country
    };
    store.saveEmail(record, first._id);
    store.saveEmail(record, first._id);
    store.saveEmail(record, second._id);
    store.recordCrawl(first._id, { emailCount: 1, uniqueEmailsFound: 1, failed: false });
    store.updateJob(first._id, { status: 'completed', phase: 'Discovery complete' });
    store.close();
    store = createSqliteStore(DatabaseSync, file);

    const firstResult = store.getJob(first._id);
    assert.equal(firstResult.status, 'partial');
    assert.equal(firstResult.progress.websitesCrawled, 1);
    assert.equal(firstResult.uniqueEmailsFound, 1);
    assert.equal(store.listJobs({ status: 'partial', search: 'INDIA', page: 1, limit: 10 }).total, 1);
    assert.equal(store.listJobs({ status: 'completed', page: 1, limit: 10 }).total, 0);
    const { emails, total } = store.listEmails({ page: 1, limit: 10, search: 'CONTACT' });
    assert.equal(total, 1);
    assert.deepEqual(new Set(emails[0].searchJobIds), new Set([first._id, second._id]));
    assert.deepEqual(store.exportEmails({ searchJobId: second._id, emailType: 'business' }), [record.email]);
    assert.equal(store.stats(new Date(0)).totalEmails, 1);
    assert.equal(store.removeJob(first._id), true);
    assert.equal(store.removeJob(first._id), false);
    assert.equal(store.getJob(first._id), null);
    assert.equal(store.listJobs({ page: 1, limit: 10 }).total, 1);
    assert.deepEqual(store.stats(new Date(0)).recentSearches.map(job => job._id), [second._id]);
    assert.deepEqual(store.exportEmails({}), [record.email]);
    assert.equal(store.deleteEmail(emails[0]._id), true);
    assert.equal(store.listEmails({ page: 1, limit: 10, searchJobId: first._id, forJob: true }).total, 0);
  } finally {
    store.close();
    rmSync(file, { force: true });
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    rmdirSync(directory);
  }
});

test('category filters and exports include emails discovered by multiple searches', t => {
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const logistics = store.createJob({ category: 'Logistics' });
  const fintech = store.createJob({ category: 'Fintech' });
  const fintechRepeat = store.createJob({ category: 'fintech' });
  store.createJob({ category: 'No results' });
  const shared = { email: 'contact@shared.test', normalizedEmail: 'contact@shared.test', emailType: 'business' };
  store.saveEmail({ ...shared, category: 'Logistics', sourceUrl: 'https://shared.test/logistics' }, logistics._id);
  store.saveEmail({ ...shared, category: 'Fintech', sourceUrl: 'https://shared.test/fintech' }, fintech._id);
  store.saveEmail({ ...shared, category: 'fintech', sourceUrl: 'https://shared.test/fintech' }, fintechRepeat._id);
  store.saveEmail({ email: 'info@freight.test', normalizedEmail: 'info@freight.test', emailType: 'business',
    category: 'Logistics', sourceUrl: 'https://freight.test/' }, logistics._id);

  const filters = { page: 1, limit: 1, category: ' FINTECH ', search: 'CONTACT', emailType: 'business' };
  const { emails, total } = store.listEmails(filters);
  assert.equal(total, 1);
  assert.deepEqual(emails[0].categories, ['Fintech', 'Logistics']);
  assert.equal(emails[0].sourceUrl, 'https://shared.test/fintech');
  assert.deepEqual(store.listEmailCategories(), ['Fintech', 'Logistics']);
  assert.deepEqual(store.exportEmails({ category: 'FINTECH' }), [shared.email]);
  assert.deepEqual(store.exportEmails({ category: 'Fintech', searchJobId: logistics._id }), []);
  assert.deepEqual(store.listEmails({ page: 1, limit: 10, forJob: true, searchJobId: logistics._id }).emails[0].categories, ['Logistics']);
  store.removeJob(fintech._id);
  store.removeJob(fintechRepeat._id);
  assert.deepEqual(store.exportEmails({ category: 'Fintech' }), [shared.email]);
});

test('job results keep the area where each source website was discovered', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const store = createSqliteStore(DatabaseSync, ':memory:');
  t.after(() => store.close());
  const start = { country: 'India', state: 'Uttar Pradesh', city: 'Ghaziabad' };
  const expanded = { country: 'India', state: 'Haryana', city: 'Faridabad' };
  const first = store.createJob({ category: 'Logistics', ...start });
  const second = store.createJob({ category: 'Logistics', ...start });
  const email = { email: 'contact@company.test', normalizedEmail: 'contact@company.test', category: 'Logistics',
    emailType: 'business', sourceUrl: 'https://company.test/contact' };
  store.saveEmail({ ...email, ...start }, first._id);
  store.saveEmail({ ...email, ...start, sourceUrl: 'https://company.test/about' }, first._id);
  store.saveEmail({ ...email, ...expanded }, second._id);
  const list = searchJobId => store.listEmails({ page: 1, limit: 10, searchJobId, forJob: true }).emails;
  const firstResults = list(first._id);
  assert.equal(firstResults.length, 1);
  assert.equal(firstResults[0].sourceUrl, email.sourceUrl);
  assert.deepEqual(firstResults[0].searchLocation, start);
  assert.deepEqual(store.exportEmails({ searchJobId: first._id }), [email.email]);
  assert.deepEqual(list(second._id)[0].searchLocation, expanded);
  assert.equal(store.listEmails({ page: 1, limit: 10 }).total, 1);

  const latest = 'sales@company.test';
  store.saveEmail({ ...email, email: latest, normalizedEmail: latest }, first._id);
  const newestFirst = store.listEmails({ page: 1, limit: 10, searchJobId: first._id });
  assert.deepEqual(newestFirst.emails.map(item => item.email), [latest, email.email]);
});
