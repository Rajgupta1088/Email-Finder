import { Router } from 'express';
import { isIP } from 'node:net';
import { z } from 'zod';
import { queueSearchJob, resumeBulkSearch, isSearchJobActive, isValidObjectId } from '../services/jobService.js';
import { canResumeSearch } from '../services/jobStatus.js';
import { getStore } from '../services/store.js';
import { verificationStates } from '../services/emailVerification.js';
import { isEmailDomain, normalizeDomain, parseSearchFormula } from '../services/searchFormula.js';
import { previewSearch, requireSearchConfiguration, testSearch } from '../services/searchService.js';
import { SearchProviderError } from '../services/searchProviders.js';
import { maxGoogleResultPages, readGoogleResultText } from '../services/googleSearch.js';
import { strategyLabels } from '../services/searchPlan.js';
import { searchLocationOptions } from '../services/searchLocations.js';
import { bulkSearchLimit, bulkSearchPlan, standardSearchLimit } from '../services/bulkSearchPlan.js';
import { getUserExaKey, requireAdmin } from '../services/auth.js';
import { accountScope } from '../services/ownership.js';
import { config } from '../config.js';

const router = Router();
const validEmailType = value => !value || ['gmail', 'business'].includes(String(value));
const targetEmails = z.coerce.number().int().refine(value => [50, 100, 250, 500, 1000].includes(value), 'Choose a supported target count');
const categoryTarget = z.coerce.number().int().min(1).max(bulkSearchLimit);
const discoveryOptions = {
  strategies: z.array(z.enum(Object.keys(strategyLabels))).max(Object.keys(strategyLabels).length).optional(),
  emailDomains: z.array(z.string().trim().transform(normalizeDomain).refine(isEmailDomain, 'Enter an email domain such as gmail.com')).max(10).optional()
};
const categorySchema = z.object({
  mode: z.literal('category'),
  category: z.string().trim().min(2).max(100),
  country: z.string().trim().min(2).max(80),
  state: z.string().trim().max(120).optional(),
  city: z.string().trim().max(100).optional().default(''),
  targetEmails: categoryTarget,
  targetBasis: z.enum(['verified', 'published']).optional(),
  webResearch: z.boolean().optional(),
  scanAll: z.boolean().optional(),
  expandLocations: z.boolean().optional(),
  emailType: z.enum(['all', 'gmail', 'business']).default('business'),
  ...discoveryOptions
}).refine(input => input.targetEmails <= standardSearchLimit || input.targetBasis !== 'verified', {
  path: ['targetBasis'], message: 'Targets over 1,000 count new published emails. Verification is tracked separately.'
});
const formulaSchema = z.object({
  mode: z.literal('formula'),
  formula: z.string().trim().min(1).max(500).transform((query, context) => {
    try {
      return { query, ...parseSearchFormula(query) };
    } catch (error) {
      context.addIssue({ code: 'custom', message: error.message });
      return z.NEVER;
    }
  }),
  country: z.string().trim().max(80).optional().default(''),
  city: z.string().trim().max(100).optional().default(''),
  targetEmails,
  ...discoveryOptions
});
const websiteUrl = z.string().trim().min(1).max(500).transform((value, context) => {
  const url = URL.parse(value.includes('://') ? value : `https://${value}`);
  const host = url?.hostname.replace(/\.$/, '') || '';
  if (!url || url.href.length > 2048 || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
      isIP(host) || !isEmailDomain(host) || /\.(?:local|localhost|internal)$/i.test(host)) {
    context.addIssue({ code: 'custom', message: 'Enter a public website address such as https://company.com.' });
    return z.NEVER;
  }
  if (/^(?:(?:www|maps)\.)?google\.[a-z.]+$/i.test(host) || /^(?:g\.co|(?:maps\.app\.)?goo\.gl)$/i.test(host)) {
    context.addIssue({ code: 'custom', message: 'Open the business result and paste its website address.' });
    return z.NEVER;
  }
  url.hash = '';
  return url.href;
});
const websitesSchema = z.object({
  mode: z.literal('websites'),
  query: z.string().trim().min(2).max(500),
  websiteUrls: z.array(websiteUrl).min(1, 'Paste at least one company website link.').max(50, 'Paste up to 50 website links.')
    .transform(urls => [...new Set(urls)]),
  targetEmails,
  emailType: z.enum(['all', 'gmail', 'business']).default('all')
});
const googleSchema = z.object({
  mode: z.literal('google'),
  googleProvider: z.literal('serpapi').optional(),
  query: z.string().trim().min(2).max(500),
  targetEmails,
  emailType: z.enum(['all', 'gmail', 'business']).default('all')
});
const googleResultTextSchema = googleSchema.pick({ query: true }).extend({
  maxPages: z.number().int().min(1).max(maxGoogleResultPages)
});
const startSchema = z.discriminatedUnion('mode', [categorySchema, formulaSchema, websitesSchema, googleSchema]);

function parseCriteria(body, defaultTarget) {
  const input = startSchema.parse({ mode: 'category', ...defaultTarget, ...body });
  if (input.mode === 'google' || input.mode === 'websites') {
    return { formula: null, criteria: { ...input, category: input.query.slice(0, 100), country: '', city: '' } };
  }
  const { mode, targetEmails, strategies, emailDomains } = input;
  const formula = mode === 'formula' ? input.formula : null;
  const country = input.country || formula?.country || '';
  const city = formula?.city || input.city;
  const category = formula?.category || input.category;
  const query = formula?.query || [category, city, input.state, country].filter(Boolean).join(', ');
  const bulk = mode === 'category' && targetEmails > standardSearchLimit ? bulkSearchPlan(targetEmails) : undefined;
  return { formula, criteria: { mode, country, state: input.state, targetEmails, strategies, emailDomains, city, category, query,
    emailType: formula ? 'all' : input.emailType, targetBasis: bulk ? 'published' : input.targetBasis,
    webResearch: input.webResearch ?? (bulk ? true : undefined), scanAll: input.scanAll, expandLocations: input.expandLocations ?? (bulk ? true : undefined),
    ...(bulk && { bulk }) } };
}

function accountCriteria(req, defaults) {
  const result = parseCriteria(req.body, defaults);
  const ownerId = accountScope(req);
  if (ownerId && result.criteria.mode !== 'category') {
    throw Object.assign(new Error('Super Admin access is required for this search mode.'), { status: 403, expose: true });
  }
  if (ownerId) Object.assign(result.criteria, { ownerId, webResearch: true });
  return result;
}

router.get('/locations', (req, res, next) => {
  try {
    const { country, state } = z.object({ country: z.string().trim().max(80), state: z.string().trim().max(120).optional() }).parse(req.query);
    res.json({ success: true, data: searchLocationOptions(country, state) });
  } catch (error) {
    next(error);
  }
});

router.post('/preview', (req, res, next) => {
  try {
    const { criteria, formula } = accountCriteria(req, { targetEmails: 100 });
    const plan = previewSearch(criteria, formula);
    res.json({ success: true, data: { ...plan, strategies: strategyLabels, ...(criteria.bulk && { bulk: criteria.bulk }) } });
  } catch (error) {
    next(error);
  }
});

router.post('/test-query', async (req, res, next) => {
  try {
    const { criteria, formula } = accountCriteria(req, { targetEmails: 100 });
    const settings = criteria.ownerId ? { ...config, personalExaKey: await getUserExaKey(criteria.ownerId) } : config;
    res.json({ success: true, data: await testSearch(criteria, formula, { settings }) });
  } catch (error) {
    next(error);
  }
});

router.post('/google-results', requireAdmin, async (req, res, next) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const { query, maxPages } = googleResultTextSchema.parse(req.body);
    const data = await readGoogleResultText(query, maxPages, { signal: controller.signal });
    if (!controller.signal.aborted) res.json({ success: true, data });
  } catch (error) {
    if (!controller.signal.aborted) next(error);
  } finally {
    res.off('close', abort);
  }
});

router.post('/start', async (req, res, next) => {
  try {
    const { criteria, formula } = accountCriteria(req);
    const plan = previewSearch(criteria, formula);
    if (plan.unsupported) throw new SearchProviderError('UNSUPPORTED_QUERY', plan.unsupported);
    requireSearchConfiguration(plan);
    if (criteria.ownerId) await getUserExaKey(criteria.ownerId);
    const job = await getStore().createJob({ ...criteria, ownerName: req.user.email, verificationRequired: true, verifiedEmailsFound: 0 });
    queueSearchJob(job._id);
    res.status(202).json({ success: true, data: { job } });
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const status = String(req.query.status || '');
    if (req.query.status) {
      const allowedStatuses = ['queued', 'searching', 'discovering', 'extracting', 'completed', 'partial', 'failed'];
      if (!allowedStatuses.includes(status)) return res.status(400).json({ success: false, error: { message: 'Invalid status filter' } });
    }
    const { jobs, total } = await getStore().listJobs({ page, limit, status, ownerId: accountScope(req, true),
      search: String(req.query.search || '').slice(0, 100) });
    res.json({ success: true, data: { jobs, pagination: { page, limit, total, pages: Math.ceil(total / limit) } } });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return res.status(400).json({ success: false, error: { message: 'Invalid search job id' } });
    const job = await getStore().getJob(req.params.id.toLowerCase(), accountScope(req));
    if (!job) return res.status(404).json({ success: false, error: { message: 'Search job not found' } });
    res.json({ success: true, data: { job } });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/continue', async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return res.status(400).json({ success: false, error: { message: 'Invalid search job id' } });
    const id = req.params.id.toLowerCase();
    const store = getStore();
    const job = await store.getJob(id, accountScope(req));
    if (!job) return res.status(404).json({ success: false, error: { message: 'Search job not found' } });
    if (!canResumeSearch(job)) {
      return res.status(409).json({ success: false, error: { message: 'This search is not available to resume.' } });
    }
    if (job.ownerId) await getUserExaKey(job.ownerId);
    if (job.bulk) {
      const phase = job.execution.providerRetryAt > Date.now() ? 'Resume requested. Waiting for provider cooldown' : 'Resume queued';
      if (!await store.requestBulkResume(job, phase)) {
        return res.status(409).json({ success: false, error: { message: 'The search status changed. Refresh to see its current progress.' } });
      }
      resumeBulkSearch(job);
      return res.status(202).json({ success: true, data: { job: await store.getJob(id) } });
    }
    if (isSearchJobActive(id)) return res.status(409).json({ success: false, error: { message: 'This search is already running.' } });
    const plan = previewSearch(job, null, job.execution?.locationsSearched);
    if (!plan.queries.length) return res.status(409).json({ success: false, error: { message: 'No unsearched locations are available.' } });
    requireSearchConfiguration(plan);
    if (!await store.requeuePartialJob(id)) return res.status(409).json({ success: false, error: { message: 'This search is no longer partial.' } });
    queueSearchJob(id, { resume: true });
    res.status(202).json({ success: true, data: { job: await store.getJob(id) } });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/emails', async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return res.status(400).json({ success: false, error: { message: 'Invalid search job id' } });
    const store = getStore();
    const job = await store.getJob(req.params.id.toLowerCase(), accountScope(req));
    if (!job) return res.status(404).json({ success: false, error: { message: 'Search job not found' } });
    if (!validEmailType(req.query.emailType)) return res.status(400).json({ success: false, error: { message: 'Invalid email type filter' } });
    if (req.query.verificationStatus && ![...verificationStates, 'unverified'].includes(req.query.verificationStatus)) return res.status(400).json({ success: false, error: { message: 'Invalid verification status filter' } });
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
    const { emails, total } = await store.listEmails({
      page, limit, searchJobId: job._id, forJob: true, ownerId: job.ownerId ?? null,
      verificationStatus: req.query.verificationStatus,
      search: String(req.query.search || '').slice(0, 254), emailType: String(req.query.emailType || '')
    });
    res.json({ success: true, data: { emails, pagination: { page, limit, total, pages: Math.ceil(total / limit) } } });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return res.status(400).json({ success: false, error: { message: 'Invalid search job id' } });
    const id = req.params.id.toLowerCase();
    const store = getStore();
    const ownerId = accountScope(req);
    if (!await store.getJob(id, ownerId)) return res.status(404).json({ success: false, error: { message: 'Search job not found' } });
    if (isSearchJobActive(id)) return res.status(409).json({ success: false, error: { message: 'Wait for this search to finish before deleting it from Search History.' } });
    if (!await store.removeJob(id, ownerId)) return res.status(404).json({ success: false, error: { message: 'Search job not found' } });
    res.json({ success: true, data: { deleted: true } });
  } catch (error) {
    next(error);
  }
});

export default router;
