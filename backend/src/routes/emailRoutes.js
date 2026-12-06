import { Router } from 'express';
import { z } from 'zod';
import { isValidObjectId } from '../services/jobService.js';
import { getStore } from '../services/store.js';
import { verificationBatchSize, verificationStates, verifyStoredEmails } from '../services/emailVerification.js';

const router = Router();
const validEmailType = value => !value || ['gmail', 'business'].includes(String(value));
const validVerificationStatus = value => !value || [...verificationStates, 'unverified'].includes(value);
const verifySchema = z.object({ ids: z.array(z.string().refine(isValidObjectId)).min(1).max(verificationBatchSize) });
const readEmailFilter = query => ({
  search: String(query.search || '').slice(0, 254),
  category: String(query.category || '').trim().slice(0, 500),
  emailType: String(query.emailType || ''),
  searchJobId: query.searchJobId ? String(query.searchJobId).toLowerCase() : '',
  verificationStatus: query.verificationStatus
});

router.get('/categories', async (_req, res, next) => {
  try {
    const categories = await getStore().listEmailCategories();
    res.json({ success: true, data: { categories } });
  } catch (error) {
    next(error);
  }
});

router.get('/export', async (req, res, next) => {
  try {
    if (!validEmailType(req.query.emailType)) return res.status(400).json({ success: false, error: { message: 'Invalid email type filter' } });
    if (req.query.contactScope !== undefined) return res.status(400).json({ success: false, error: { message: 'Contact scope filter has been removed' } });
    if (!validVerificationStatus(req.query.verificationStatus)) return res.status(400).json({ success: false, error: { message: 'Invalid verification status filter' } });
    if (req.query.format && !['csv', 'txt'].includes(String(req.query.format))) return res.status(400).json({ success: false, error: { message: 'Format must be csv or txt' } });
    if (req.query.searchJobId && !isValidObjectId(req.query.searchJobId)) return res.status(400).json({ success: false, error: { message: 'Invalid search job id' } });
    const store = getStore();
    const filter = readEmailFilter(req.query);
    if (filter.searchJobId && !await store.getJob(filter.searchJobId)) return res.status(404).json({ success: false, error: { message: 'Search job not found' } });
    const emails = await store.exportEmails(filter);
    emails.sort();
    const format = req.query.format === 'txt' ? 'txt' : 'csv';
    const body = format === 'txt' ? emails.join('\n') : ['email', ...emails.map(email => `"${email.replaceAll('"', '""')}"`)].join('\r\n');
    res.setHeader('Content-Type', format === 'txt' ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="emails.${format}"`);
    res.send(body);
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req, res, next) => {
  try {
    if (!validEmailType(req.query.emailType)) return res.status(400).json({ success: false, error: { message: 'Invalid email type filter' } });
    if (req.query.contactScope !== undefined) return res.status(400).json({ success: false, error: { message: 'Contact scope filter has been removed' } });
    if (!validVerificationStatus(req.query.verificationStatus)) return res.status(400).json({ success: false, error: { message: 'Invalid verification status filter' } });
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(1000, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
    if (req.query.searchJobId && !isValidObjectId(req.query.searchJobId)) return res.status(400).json({ success: false, error: { message: 'Invalid search job id' } });
    const store = getStore();
    const filter = readEmailFilter(req.query);
    if (filter.searchJobId && !await store.getJob(filter.searchJobId)) return res.status(404).json({ success: false, error: { message: 'Search job not found' } });
    const { emails, total } = await store.listEmails({ page, limit, ...filter });
    res.json({ success: true, data: { emails, pagination: { page, limit, total, pages: Math.ceil(total / limit) } } });
  } catch (error) {
    next(error);
  }
});

router.post('/verify', async (req, res, next) => {
  try {
    const { ids } = verifySchema.parse(req.body);
    const store = getStore();
    const addresses = await store.getEmailsByIds([...new Set(ids.map(id => id.toLowerCase()))]);
    const results = await verifyStoredEmails(store, addresses);
    res.json({ success: true, data: { checked: results.size } });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    z.string().refine(isValidObjectId, 'Invalid email id').parse(req.params.id);
    const deleted = await getStore().deleteEmail(req.params.id.toLowerCase());
    if (!deleted) return res.status(404).json({ success: false, error: { message: 'Email not found' } });
    res.json({ success: true, data: { deleted: true } });
  } catch (error) {
    next(error);
  }
});

export default router;
