import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { activeJobStatuses, describeSearchJob } from './jobStatus.js';
import { verificationProvider } from './emailVerification.js';
import { emailCategoryKey, uniqueEmailCategories } from './emailCategories.js';
import { searchLocationOf } from './searchLocations.js';
import { createSqliteKeepAliveStore } from '../keepalive/store.js';

export function createSqliteStore(DatabaseSync, file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.function('fold_case', { deterministic: true }, value => value.toLowerCase());
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, document TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS emails (
      id TEXT PRIMARY KEY, address TEXT NOT NULL, type TEXT NOT NULL,
      discovered_at TEXT NOT NULL, document TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT '', UNIQUE(owner_id, address)
    );
    CREATE TABLE IF NOT EXISTS sources (
      email_id TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id), url TEXT NOT NULL, location TEXT,
      PRIMARY KEY (email_id, job_id, url)
    );
    CREATE TABLE IF NOT EXISTS bulk_search_checkpoints (
      job_id TEXT NOT NULL REFERENCES jobs(id), key TEXT NOT NULL, query_progress TEXT,
      PRIMARY KEY (job_id, key)
    );
    CREATE INDEX IF NOT EXISTS jobs_created_at ON jobs(created_at);
    CREATE INDEX IF NOT EXISTS emails_discovered_at ON emails(discovered_at);
    CREATE INDEX IF NOT EXISTS sources_job_id ON sources(job_id, email_id);
  `);

  const newId = () => randomBytes(12).toString('hex');
  const now = () => new Date().toISOString();
  const readDocument = row => row ? JSON.parse(row.document) : null;
  const visibleJobs = "json_extract(document, '$.removedAt') IS NULL";
  const getJob = id => readDocument(db.prepare(`SELECT document FROM jobs WHERE id = ? AND ${visibleJobs}`).get(id));
  const saveJob = job => db.prepare('UPDATE jobs SET document = ? WHERE id = ?')
    .run(JSON.stringify({ ...job, updatedAt: now() }), job._id);

  function transaction(run) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const hasEmailOwner = () => db.prepare('PRAGMA table_info(emails)').all().some(column => column.name === 'owner_id');
  if (!hasEmailOwner()) {
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(() => {
        if (hasEmailOwner()) return;
        db.exec(`CREATE TABLE emails_with_owner (
          id TEXT PRIMARY KEY, address TEXT NOT NULL, type TEXT NOT NULL,
          discovered_at TEXT NOT NULL, document TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT '', UNIQUE(owner_id, address)
        );
        INSERT INTO emails_with_owner(id, address, type, discovered_at, document)
          SELECT id, address, type, discovered_at, document FROM emails;
        DROP TABLE emails;
        ALTER TABLE emails_with_owner RENAME TO emails;
        CREATE INDEX emails_discovered_at ON emails(discovered_at);`);
      });
    } finally { db.exec('PRAGMA foreign_keys = ON'); }
  }

  const jobOwner = "coalesce(json_extract(document, '$.ownerId'), '')";
  db.exec(`
    CREATE INDEX IF NOT EXISTS emails_owner_date ON emails(owner_id, discovered_at);
    CREATE INDEX IF NOT EXISTS jobs_visible_owner_date ON jobs(${jobOwner}, created_at) WHERE ${visibleJobs};
  `);
  const scopeValues = ownerId => ownerId === undefined ? [null, null] : [ownerId ?? '', ownerId ?? ''];
  const jobsScope = `(? IS NULL OR ${jobOwner} = ?)`;
  const emailsScope = '(? IS NULL OR owner_id = ?)';

  const hasSourceLocation = () => db.prepare('PRAGMA table_info(sources)').all().some(column => column.name === 'location');
  if (!hasSourceLocation()) transaction(() => {
    if (!hasSourceLocation()) db.exec('ALTER TABLE sources ADD COLUMN location TEXT');
  });
  const hasQueryProgress = () => db.prepare('PRAGMA table_info(bulk_search_checkpoints)').all().some(column => column.name === 'query_progress');
  if (!hasQueryProgress()) transaction(() => {
    if (!hasQueryProgress()) db.exec('ALTER TABLE bulk_search_checkpoints ADD COLUMN query_progress TEXT');
  });

  const savedCategory = "trim(coalesce(json_extract(emails.document, '$.category'), ''))";
  const jobCategory = "trim(coalesce(json_extract(jobs.document, '$.category'), ''))";

  function emailFilter({ search = '', emailType = '', searchJobId = '', verificationStatus = '', category = '', ownerId }) {
    const categoryKey = emailCategoryKey(category);
    const categoryMatch = `EXISTS (SELECT 1 FROM sources JOIN jobs ON jobs.id = sources.job_id
      WHERE sources.email_id = emails.id AND fold_case(${jobCategory}) = ?${searchJobId ? ' AND sources.job_id = ?' : ''})`;
    const categoryWhere = searchJobId ? categoryMatch : `(fold_case(${savedCategory}) = ? OR ${categoryMatch})`;
    const categoryParams = searchJobId ? [categoryKey, searchJobId] : [categoryKey, categoryKey];
    const jobWhere = searchJobId ? 'AND emails.id IN (SELECT email_id FROM sources WHERE job_id = ?)' : '';
    return [
      `WHERE ${emailsScope} AND (? = '' OR instr(address, ?) > 0) AND (? = '' OR type = ?)
       ${jobWhere}
       AND (? = '' OR CASE WHEN json_extract(document, '$.verification.provider') = ?
        THEN json_extract(document, '$.verification.status') ELSE 'unverified' END = ?)
       ${categoryKey ? `AND ${categoryWhere}` : ''}`,
      [...scopeValues(ownerId), search, search.toLowerCase(), emailType, emailType, ...(searchJobId ? [searchJobId] : []), verificationStatus, verificationProvider, verificationStatus,
        ...(categoryKey ? categoryParams : [])]
    ];
  }

  function linkEmail(id, jobId, email) {
    const location = searchLocationOf(email);
    db.prepare('INSERT INTO sources(email_id, job_id, url, location) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(id, jobId, email.sourceUrl, location ? JSON.stringify(location) : null);
  }

  function insertEmail(email) {
    const record = { ...email, _id: newId(), discoveredAt: now() };
    const { changes } = db.prepare('INSERT INTO emails VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, address) DO NOTHING')
      .run(record._id, record.normalizedEmail, record.emailType, record.discoveredAt, JSON.stringify(record), record.ownerId ?? '');
    return changes ? record._id : null;
  }

  return {
    close: () => db.close(),
    keepAlive: createSqliteKeepAliveStore(db, transaction),
    createJob(input) {
      const timestamp = now();
      const job = {
        ...input, _id: newId(), status: 'queued', progress: { phase: 'Queued', websitesCrawled: 0, emailsExtracted: 0 },
        totalWebsitesFound: 0, totalEmailsFound: 0, uniqueEmailsFound: 0, failedWebsites: 0,
        error: null, startedAt: null, completedAt: null, createdAt: timestamp, updatedAt: timestamp, __v: 0
      };
      db.prepare('INSERT INTO jobs VALUES (?, ?, ?)').run(job._id, timestamp, JSON.stringify(job));
      return job;
    },
    getJob: (id, ownerId) => describeSearchJob(readDocument(db.prepare(`SELECT document FROM jobs WHERE id = ? AND ${visibleJobs} AND ${jobsScope}`)
      .get(id, ...scopeValues(ownerId)))),
    getRecoveryJobs({ includePartial = true } = {}) {
      const statuses = activeJobStatuses.map(() => '?').join(', ');
      return db.prepare(`SELECT document FROM jobs WHERE ${visibleJobs} AND (json_extract(document, '$.status') IN (${statuses})
        OR json_extract(document, '$.resumeRequestedAt') IS NOT NULL
        OR (? AND json_extract(document, '$.status') = 'partial' AND json_extract(document, '$.mode') = 'category')) ORDER BY created_at`)
        .all(...activeJobStatuses, Number(includePartial)).map(readDocument);
    },
    requeuePartialJob(id, bulk) {
      return transaction(() => {
        const job = getJob(id);
        if (job?.status !== 'partial') return false;
        saveJob({ ...job, status: 'queued', completedAt: null, error: null, errorCode: null, ...(bulk && { bulk }),
          progress: { ...job.progress, phase: 'Queued to continue' } });
        return true;
      });
    },
    requestBulkResume(observed, phase) {
      return transaction(() => {
        const job = getJob(observed._id);
        if (!job || job.status !== observed.status || job.updatedAt !== observed.updatedAt || job.resumeRequestedAt) return false;
        saveJob({ ...job, status: 'queued', completedAt: null, error: null, errorCode: null, resumeRequestedAt: now(),
          bulk: { ...job.bulk, running: 0, incomplete: 0, queued: job.bulk.planned - job.bulk.completed },
          progress: { ...job.progress, phase } });
        return true;
      });
    },
    removeJob(id, ownerId) {
      return db.prepare(`UPDATE jobs SET document = json_set(document, '$.removedAt', ?) WHERE id = ? AND ${visibleJobs} AND ${jobsScope}`)
        .run(now(), id, ...scopeValues(ownerId)).changes > 0;
    },
    updateJob(id, { phase, resetWebsiteProgress, ...changes }) {
      return transaction(() => {
        const job = getJob(id);
        if (!job) return;
        if (resetWebsiteProgress) {
          Object.assign(job, { totalWebsitesFound: 0, totalEmailsFound: 0, failedWebsites: 0 });
          Object.assign(job.progress, { websitesCrawled: 0, emailsExtracted: 0 });
        }
        saveJob({ ...job, ...changes, progress: { ...job.progress, phase } });
      });
    },
    recordCrawl(id, { emailCount, uniqueEmailsFound, failed }) {
      transaction(() => {
        const job = getJob(id);
        if (!job) return;
        job.progress.websitesCrawled += 1;
        job.progress.emailsExtracted += emailCount;
        job.totalEmailsFound += emailCount;
        job.failedWebsites += Number(failed);
        job.uniqueEmailsFound = Math.max(job.uniqueEmailsFound, uniqueEmailsFound);
        saveJob(job);
      });
    },
    listJobs({ status = '', search = '', page, limit, ownerId }) {
      const needle = search.toLowerCase();
      const statusExpression = `CASE WHEN json_extract(document, '$.status') = 'completed'
        AND coalesce(json_extract(document, '$.uniqueEmailsFound'), 0) < json_extract(document, '$.targetEmails')
        THEN 'partial' ELSE json_extract(document, '$.status') END`;
      const where = `WHERE ${visibleJobs} AND ${jobsScope} AND (? = '' OR (${statusExpression}) = ?) AND
        (? = '' OR instr(fold_case(json_extract(document, '$.category')), ?) > 0
         OR instr(fold_case(json_extract(document, '$.country')), ?) > 0
         OR instr(fold_case(coalesce(json_extract(document, '$.state'), '')), ?) > 0
         OR instr(fold_case(json_extract(document, '$.city')), ?) > 0
         OR instr(fold_case(json_extract(document, '$.query')), ?) > 0)`;
      const params = [...scopeValues(ownerId), status, status, needle, needle, needle, needle, needle, needle];
      const { total } = db.prepare(`SELECT count(*) AS total FROM jobs ${where}`).get(...params);
      const jobs = db.prepare(`SELECT document FROM jobs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
        .all(...params, limit, (page - 1) * limit).map(readDocument);
      return { jobs: jobs.map(describeSearchJob), total };
    },
    saveEmail(email, searchJobId) {
      transaction(() => {
        const id = insertEmail(email) || db.prepare('SELECT id FROM emails WHERE owner_id = ? AND address = ?').get(email.ownerId ?? '', email.normalizedEmail).id;
        linkEmail(id, searchJobId, email);
      });
    },
    getBulkContacts(searchJobId) {
      return db.prepare(`SELECT DISTINCT emails.document FROM sources JOIN emails ON emails.id = sources.email_id
        WHERE sources.job_id = ? AND json_extract(emails.document, '$.bulkJobId') = ?`)
        .all(searchJobId, searchJobId).map(readDocument);
    },
    saveBulkEmail(email, searchJobId, bulkBatch) {
      return transaction(() => {
        const id = insertEmail({ ...email, bulkJobId: searchJobId, bulkBatch });
        if (id) linkEmail(id, searchJobId, email);
        return Boolean(id);
      });
    },
    getBulkCheckpoints(searchJobId) {
      return db.prepare('SELECT key FROM bulk_search_checkpoints WHERE job_id = ? AND query_progress IS NULL')
        .all(searchJobId).map(row => row.key);
    },
    saveBulkCheckpoint(searchJobId, key) {
      db.prepare('INSERT INTO bulk_search_checkpoints(job_id, key) VALUES (?, ?) ON CONFLICT DO NOTHING').run(searchJobId, key);
    },
    getBulkQueryProgress(searchJobId) {
      return db.prepare('SELECT key, query_progress FROM bulk_search_checkpoints WHERE job_id = ? AND query_progress IS NOT NULL')
        .all(searchJobId).map(row => ({ key: row.key, queryProgress: JSON.parse(row.query_progress) }));
    },
    saveBulkQueryProgress(searchJobId, key, queryProgress) {
      db.prepare(`INSERT INTO bulk_search_checkpoints(job_id, key, query_progress) VALUES (?, ?, ?)
        ON CONFLICT (job_id, key) DO UPDATE SET query_progress = excluded.query_progress`).run(searchJobId, key, JSON.stringify(queryProgress));
    },
    listEmailCategories(ownerId) {
      const rows = db.prepare(`SELECT ${savedCategory} AS category FROM emails WHERE ${emailsScope} UNION
        SELECT ${jobCategory} AS category FROM jobs WHERE ${jobsScope} AND EXISTS (SELECT 1 FROM sources WHERE sources.job_id = jobs.id)`)
        .all(...scopeValues(ownerId), ...scopeValues(ownerId));
      return uniqueEmailCategories(rows.map(row => row.category));
    },
    listEmails({ page, limit, forJob = false, ...filter }) {
      const [where, params] = emailFilter(filter);
      const { total } = db.prepare(`SELECT count(*) AS total FROM emails ${where}`).get(...params);
      const rows = db.prepare(`SELECT document FROM emails ${where} ORDER BY ${forJob ? 'address' : 'discovered_at DESC, rowid DESC'} LIMIT ? OFFSET ?`)
        .all(...params, limit, (page - 1) * limit).map(readDocument);
      const jobId = filter.searchJobId;
      const categoryKey = emailCategoryKey(filter.category);
      const sources = db.prepare(`SELECT sources.job_id, sources.url, sources.location, ${jobCategory} AS category,
        json_extract(jobs.document, '$.city') AS city, json_extract(jobs.document, '$.state') AS state,
        json_extract(jobs.document, '$.country') AS country
        FROM sources LEFT JOIN jobs ON jobs.id = sources.job_id WHERE sources.email_id = ? ORDER BY sources.rowid`);
      const emails = rows.map(({ _id, email, normalizedEmail, emailType, sourceUrl, discoveredAt, verification, bulkJobId, bulkBatch, ...context }) => {
        const memberships = sources.all(_id);
        const source = jobId ? memberships.find(entry => entry.job_id === jobId) :
          categoryKey ? memberships.find(entry => emailCategoryKey(entry.category) === categoryKey) : null;
        const categories = uniqueEmailCategories(jobId ? [source?.category || context.category] :
          [context.category, ...memberships.map(membership => membership.category)]);
        const searchLocation = source?.location ? JSON.parse(source.location) : searchLocationOf(source || context);
        const result = { _id, email, normalizedEmail, emailType, sourceUrl: source?.url || sourceUrl, discoveredAt, categories, searchLocation,
          ...(context.ownerId && { ownerId: context.ownerId }), ...(context.ownerName && { ownerName: context.ownerName }) };
        if (verification?.provider === verificationProvider) result.verification = verification;
        if (forJob) return result;
        const searchJobIds = [...new Set(memberships.map(row => row.job_id))];
        return { ...result, ...context, searchJobIds };
      });
      return { emails, total };
    },
    getEmailTargets(ids, ownerId) {
      if (!ids.length) return [];
      return db.prepare(`SELECT address AS normalizedEmail, nullif(owner_id, '') AS ownerId FROM emails WHERE ${emailsScope} AND id IN (${ids.map(() => '?').join(',')})`)
        .all(...scopeValues(ownerId), ...ids);
    },
    getEmailVerifications(addresses, ownerId = null) {
      if (!addresses.length) return [];
      return db.prepare(`SELECT address, document FROM emails WHERE owner_id = ? AND address IN (${addresses.map(() => '?').join(',')})`)
        .all(ownerId ?? '', ...addresses).map(row => ({ address: row.address, verification: readDocument(row).verification }));
    },
    saveEmailVerifications(results, ownerId = null) {
      const statement = db.prepare("UPDATE emails SET document = json_set(document, '$.verification', json(?)) WHERE owner_id = ? AND address = ? AND coalesce(json_extract(document, '$.verification.checkedAt'), '') <= ?");
      transaction(() => {
        for (const { address, verification } of results) statement.run(JSON.stringify(verification), ownerId ?? '', address, verification.checkedAt);
      });
    },
    exportEmails(filter) {
      const [where, params] = emailFilter(filter);
      return db.prepare(`SELECT DISTINCT address FROM emails ${where} ORDER BY address`).all(...params).map(row => row.address);
    },
    deleteEmail(id, ownerId) {
      return db.prepare(`DELETE FROM emails WHERE id = ? AND ${emailsScope}`).run(id, ...scopeValues(ownerId)).changes > 0;
    },
    stats(today, ownerId) {
      const scope = ownerId === undefined ? [] : [ownerId ?? ''];
      const emails = scope.length ? 'WHERE owner_id = ?' : '';
      const jobs = scope.length ? `${visibleJobs} AND ${jobOwner} = ?` : visibleJobs;
      const { totalEmails } = db.prepare(`SELECT count(*) AS totalEmails FROM emails ${emails}`).get(...scope);
      const { emailsToday } = db.prepare(`SELECT count(*) AS emailsToday FROM emails WHERE discovered_at >= ? ${scope.length ? 'AND owner_id = ?' : ''}`).get(today.toISOString(), ...scope);
      const { totalJobs } = db.prepare(`SELECT count(*) AS totalJobs FROM jobs WHERE ${jobs}`).get(...scope);
      const recentSearches = db.prepare(`SELECT document FROM jobs WHERE ${jobs} ORDER BY created_at DESC LIMIT 5`).all(...scope).map(readDocument);
      return { totalEmails, totalJobs, emailsToday, recentSearches: recentSearches.map(describeSearchJob) };
    }
  };
}
