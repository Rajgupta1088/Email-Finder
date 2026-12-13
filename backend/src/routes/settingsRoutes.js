import { Router } from 'express';
import { config } from '../config.js';
import { databaseType } from '../services/store.js';
import { verificationBatchSize, verificationProvider } from '../services/emailVerification.js';

const router = Router();

router.get('/', (req, res) => {
  res.json({
    success: true,
    data: {
      databaseType,
      searchProvider: req.user.role === 'superadmin' ? config.searchProvider : 'exa',
      verificationProvider,
      verificationBatchSize,
      searxngUrl: req.user.role === 'superadmin' && config.searchProvider === 'searxng' ? config.searxngUrl : null,
      searchMaxResults: config.searchMaxResults,
      searchMaxQueries: config.searchMaxQueries,
      searchMaxPagesPerQuery: config.searchMaxPagesPerQuery,
      searchMaxRequests: config.searchMaxRequests,
      searchMaxCrawlPages: config.searchMaxCrawlPages,
      searchRequestIntervalMs: config.searchRequestIntervalMs,
      jobConcurrency: config.jobConcurrency,
      bulkSearchWorkers: config.bulkSearchWorkers,
      jobMaxRuntimeMs: config.jobMaxRuntimeMs,
      crawlConcurrency: config.crawlConcurrency,
      crawlTimeoutMs: config.crawlTimeoutMs,
      crawlMaxPageBytes: config.crawlMaxPageBytes,
      crawlMaxPagesPerDomain: config.crawlMaxPagesPerDomain,
      crawlDomainDelayMs: config.crawlDomainDelayMs,
      crawlMaxRedirects: config.crawlMaxRedirects
    }
  });
});

export default router;
