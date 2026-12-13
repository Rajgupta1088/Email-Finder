import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backendDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(backendDirectory, '../..');
const envFile = process.env.ENV_FILE || path.join(projectDirectory, '.env');
dotenv.config({ path: envFile });

export function readLocalExaEncryptionSecret() {
  const local = {};
  dotenv.config({ path: envFile, processEnv: local });
  return local.EXA_KEY_ENCRYPTION_SECRET?.trim() || '';
}

const numberFromEnv = (name, fallback) => {
  const parsed = Number(process.env[name]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, 2_147_483_647) : fallback;
};
const nonNegativeInteger = (name, fallback) => process.env[name]?.trim() === '0' ? 0 : numberFromEnv(name, fallback);

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  onRender: process.env.RENDER === 'true',
  port: numberFromEnv('PORT', 4002),
  clientOrigin: process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL || `http://localhost:${numberFromEnv('WEB_PORT', 5175)}`,
  mongoUri: process.env.MONGODB_URI || process.env.MONGO_URI || '',
  databaseFile: process.env.DATABASE_FILE === ':memory:' ? ':memory:' : path.resolve(projectDirectory, process.env.DATABASE_FILE || '.data/email-finder.sqlite'),
  searchProvider: process.env.SEARCH_PROVIDER || 'wikidata',
  overtureEnabled: !/^(false|0)$/i.test(process.env.OVERTURE_ENABLED?.trim() || ''),
  overtureTimeoutMs: numberFromEnv('OVERTURE_TIMEOUT_MS', 90000),
  braveSearchApiKey: process.env.BRAVE_SEARCH_API_KEY?.trim() || '',
  exaApiKey: process.env.EXA_API_KEY?.trim() || '',
  exaKeyEncryptionSecret: process.env.EXA_KEY_ENCRYPTION_SECRET?.trim() || '',
  serpApiKey: process.env.SERPAPI_API_KEY?.trim() || '',
  serpApiFinderKey: process.env.SERPAPI_FINDER_API_KEY?.trim() || '',
  googleSearchApiKey: process.env.GOOGLE_SEARCH_API_KEY?.trim() || '',
  googleSearchEngineId: process.env.GOOGLE_SEARCH_ENGINE_ID?.trim() || '',
  googlePlacesApiKey: process.env.GOOGLE_PLACES_API_KEY?.trim() || '',
  searxngApiToken: process.env.SEARXNG_API_TOKEN?.trim() || '',
  smtpHeloName: process.env.SMTP_HELO_NAME?.trim() || '',
  smtpProbeFrom: process.env.SMTP_PROBE_FROM?.trim() || '',
  searxngUrl: process.env.SEARXNG_URL || 'http://localhost:8080',
  searchTimeoutMs: numberFromEnv('SEARCH_TIMEOUT_MS', numberFromEnv('SEARXNG_TIMEOUT_MS', 12000)),
  searchMaxResults: numberFromEnv('SEARCH_MAX_RESULTS', 300),
  searchMaxQueries: numberFromEnv('SEARCH_MAX_QUERIES', 20),
  searchMaxPagesPerQuery: numberFromEnv('SEARCH_MAX_PAGES_PER_QUERY', 3),
  searchMaxRequests: numberFromEnv('SEARCH_MAX_REQUESTS', 60),
  searchRequestIntervalMs: numberFromEnv('SEARCH_REQUEST_INTERVAL_MS', 1100),
  searchMaxRetries: Math.min(4, nonNegativeInteger('SEARCH_MAX_RETRIES', 2)),
  searchMaxCrawlPages: numberFromEnv('SEARCH_MAX_CRAWL_PAGES', 600),
  searchSynonyms: process.env.SEARCH_SYNONYMS_JSON || '{}',
  crawlDeniedHosts: (process.env.CRAWL_DENIED_HOSTS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean),
  crawlMaxPdfPages: numberFromEnv('CRAWL_MAX_PDF_PAGES', 8),
  crawlConcurrency: numberFromEnv('CRAWL_CONCURRENCY', 3),
  crawlTimeoutMs: numberFromEnv('CRAWL_TIMEOUT_MS', 10000),
  crawlMaxPageBytes: numberFromEnv('CRAWL_MAX_PAGE_BYTES', 1500000),
  crawlMaxPagesPerDomain: numberFromEnv('CRAWL_MAX_PAGES_PER_DOMAIN', 5),
  crawlDomainDelayMs: nonNegativeInteger('CRAWL_DOMAIN_DELAY_MS', 1000),
  crawlMaxRedirects: numberFromEnv('CRAWL_MAX_REDIRECTS', 4),
  jobMaxRuntimeMs: numberFromEnv('JOB_MAX_RUNTIME_MS', 900000),
  jobConcurrency: Math.min(4, numberFromEnv('JOB_CONCURRENCY', 2)),
  bulkSearchWorkers: Math.min(50, numberFromEnv('BULK_SEARCH_WORKERS', 20))
};
