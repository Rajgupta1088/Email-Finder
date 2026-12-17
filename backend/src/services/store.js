import mongoose from 'mongoose';
import { config } from '../config.js';
import { Email } from '../models/Email.js';
import { SearchJob } from '../models/SearchJob.js';
import { BulkSearchCheckpoint } from '../models/BulkSearchCheckpoint.js';
import { createSqliteStore } from './sqliteStore.js';
import { activeJobStatuses, describeSearchJob } from './jobStatus.js';
import { verificationProvider } from './emailVerification.js';
import { emailCategoryKey, uniqueEmailCategories } from './emailCategories.js';
import { searchLocationOf } from './searchLocations.js';
import { initializeKeepAliveIndexes, mongoKeepAliveStore } from '../keepalive/store.js';
import { mongoOwner } from './ownership.js';

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const visibleJobs = { removedAt: null };
let sqlite;

export const databaseType = config.mongoUri ? 'mongodb' : 'sqlite';

export async function connectDatabase() {
  if (config.mongoUri) {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 8, maxIdleTimeMS: 60000 });
    await Email.createIndexes();
    const indexes = await Email.listIndexes();
    for (const { name, key, unique } of indexes) {
      if (!unique || Object.keys(key).length !== 1 || key.normalizedEmail !== 1) continue;
      try { await Email.collection.dropIndex(name); }
      catch (error) { if (error.code !== 27) throw error; }
    }
    await initializeKeepAliveIndexes();
    return;
  }
  const { DatabaseSync } = await import('node:sqlite');
  sqlite = createSqliteStore(DatabaseSync, config.databaseFile);
}

export async function disconnectDatabase() {
  if (config.mongoUri) await mongoose.disconnect();
  else {
    sqlite?.close();
    sqlite = undefined;
  }
}

export function databaseReady() {
  return config.mongoUri ? mongoose.connection.readyState === 1 : Boolean(sqlite);
}

export function isMongoConnectionError(error) {
  return error instanceof mongoose.mongo.MongoNetworkError ||
    error instanceof mongoose.mongo.MongoServerSelectionError ||
    error instanceof mongoose.Error.MongooseServerSelectionError ||
    error instanceof mongoose.mongo.MongoNotConnectedError;
}

export function getStore() {
  if (!databaseReady()) {
    throw Object.assign(new Error(`${config.mongoUri ? 'MongoDB' : 'Local database'} is unavailable. Try again shortly.`), { status: 503, expose: true });
  }
  return config.mongoUri ? mongoStore : sqlite;
}

async function emailFilter({ search, emailType, searchJobId, verificationStatus, category, ownerId }) {
  const filter = mongoOwner(ownerId);
  if (search) filter.normalizedEmail = { $regex: escapeRegex(search), $options: 'i' };
  if (emailType) filter.emailType = emailType;
  if (searchJobId) filter.searchJobIds = searchJobId;
  if (verificationStatus === 'unverified') filter['verification.provider'] = { $ne: verificationProvider };
  else if (verificationStatus) {
    filter['verification.provider'] = verificationProvider;
    filter['verification.status'] = verificationStatus;
  }
  if (emailCategoryKey(category)) {
    const match = { $regex: `^\\s*${escapeRegex(category.trim())}\\s*$`, $options: 'i' };
    if (searchJobId) {
      if (!await SearchJob.exists({ _id: searchJobId, category: match })) filter._id = { $in: [] };
    } else {
      const jobIds = await SearchJob.distinct('_id', { category: match });
      filter.$or = [{ category: match }, { searchJobIds: { $in: jobIds } }, { searchJobId: { $in: jobIds } }];
    }
  }
  return filter;
}

const mongoStore = {
  keepAlive: mongoKeepAliveStore,
  createJob: input => SearchJob.create(input),
  getJob: async (id, ownerId) => describeSearchJob(await SearchJob.findOne({ _id: id, ...visibleJobs, ...mongoOwner(ownerId) }).lean()),
  async removeJob(id, ownerId) {
    const result = await SearchJob.updateOne({ _id: id, ...visibleJobs, ...mongoOwner(ownerId) }, { $set: { removedAt: new Date() } });
    return result.modifiedCount > 0;
  },
  updateJob(id, { phase, resetWebsiteProgress, ...changes }) {
    const reset = resetWebsiteProgress ? {
      totalWebsitesFound: 0, totalEmailsFound: 0, failedWebsites: 0,
      'progress.websitesCrawled': 0, 'progress.emailsExtracted': 0
    } : {};
    return SearchJob.updateOne({ _id: id, ...visibleJobs }, { $set: { ...reset, ...changes, 'progress.phase': phase } });
  },
  recordCrawl(id, { emailCount, uniqueEmailsFound, failed }) {
    return SearchJob.updateOne({ _id: id, ...visibleJobs }, {
      $inc: { 'progress.websitesCrawled': 1, 'progress.emailsExtracted': emailCount, totalEmailsFound: emailCount, failedWebsites: Number(failed) },
      $max: { uniqueEmailsFound }
    });
  },
  async listJobs({ status, search, page, limit, ownerId }) {
    const belowTarget = { $lt: [{ $ifNull: ['$uniqueEmailsFound', 0] }, '$targetEmails'] };
    const conditions = [];
    if (status === 'partial') conditions.push({ $or: [{ status }, { status: 'completed', $expr: belowTarget }] });
    else if (status === 'completed') conditions.push({ status, $expr: { $not: [belowTarget] } });
    else if (status) conditions.push({ status });
    if (search) conditions.push({ $or: ['category', 'country', 'state', 'city', 'query'].map(key => ({ [key]: { $regex: escapeRegex(search), $options: 'i' } })) });
    const filter = { ...visibleJobs, ...mongoOwner(ownerId), ...(conditions.length && { $and: conditions }) };
    const [jobs, total] = await Promise.all([
      SearchJob.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      SearchJob.countDocuments(filter)
    ]);
    return { jobs: jobs.map(describeSearchJob), total };
  },
  getRecoveryJobs({ includePartial = true } = {}) {
    const candidates = [{ status: { $in: activeJobStatuses } }, { resumeRequestedAt: { $ne: null } }];
    if (includePartial) candidates.push({ status: 'partial', mode: 'category' });
    return SearchJob.find({ ...visibleJobs, $or: candidates }).setOptions({ timeoutMS: 8_000 })
      .select('status mode startedAt createdAt bulk execution.moreLocations execution.providerRetryAt expandLocations resumeRequestedAt errorCode verificationRequired targetBasis verifiedEmailsFound uniqueEmailsFound targetEmails')
      .sort({ createdAt: 1 }).lean();
  },
  async requeuePartialJob(id, bulk) {
    const result = await SearchJob.updateOne({ _id: id, ...visibleJobs, status: 'partial' }, { $set: {
      status: 'queued', completedAt: null, error: null, errorCode: null, 'progress.phase': 'Queued to continue', ...(bulk && { bulk })
    } });
    return result.modifiedCount > 0;
  },
  async requestBulkResume(job, phase) {
    const result = await SearchJob.updateOne({ _id: job._id, ...visibleJobs, status: job.status,
      updatedAt: job.updatedAt, resumeRequestedAt: null }, { $set: {
      status: 'queued', completedAt: null, error: null, errorCode: null, 'progress.phase': phase,
      resumeRequestedAt: new Date(), 'bulk.running': 0, 'bulk.incomplete': 0, 'bulk.queued': job.bulk.planned - job.bulk.completed
    } });
    return result.modifiedCount > 0;
  },
  async saveEmail(email, searchJobId) {
    const { normalizedEmail, sourceUrl } = email;
    const filter = { normalizedEmail, ownerId: email.ownerId ?? null };
    const membership = { $addToSet: { searchJobIds: searchJobId } };
    try {
      await Email.updateOne(filter, { $setOnInsert: { ...email, searchJobId }, ...membership }, { upsert: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
      await Email.updateOne(filter, membership);
    }
    const reference = { sourceUrl, searchJobId };
    await Email.updateOne(
      { ...filter, sourceReferences: { $not: { $elemMatch: reference } } },
      { $push: { sourceReferences: { ...reference, searchLocation: searchLocationOf(email), discoveredAt: new Date() } } }
    );
  },
  async getBulkContacts(searchJobId) {
    await Email.init();
    return Email.find({ searchJobId, bulkBatch: { $exists: true } })
      .select('normalizedEmail bulkBatch verification').lean();
  },
  async saveBulkEmail(email, searchJobId, bulkBatch) {
    const now = new Date();
    const source = { sourceUrl: email.sourceUrl, searchJobId, searchLocation: searchLocationOf(email), discoveredAt: now };
    try {
      const result = await Email.updateOne({ normalizedEmail: email.normalizedEmail, ownerId: email.ownerId ?? null }, { $setOnInsert: {
        ...email, searchJobId, bulkBatch, searchJobIds: [searchJobId], sourceReferences: [source],
        discoveredAt: now, createdAt: now, updatedAt: now
      } }, { upsert: true, timestamps: false });
      return result.upsertedCount === 1;
    } catch (error) {
      if (error.code !== 11000) throw error;
      return false;
    }
  },
  async getBulkCheckpoints(searchJobId) {
    const rows = await BulkSearchCheckpoint.find({ searchJobId, queryProgress: { $exists: false } }).select('key -_id').lean();
    return rows.map(row => row.key);
  },
  saveBulkCheckpoint(searchJobId, key) {
    return BulkSearchCheckpoint.updateOne({ _id: `${searchJobId}:${key}` }, {
      $setOnInsert: { searchJobId, key }
    }, { upsert: true });
  },
  getBulkQueryProgress(searchJobId) {
    return BulkSearchCheckpoint.find({ searchJobId, queryProgress: { $exists: true } }).select('key queryProgress -_id').lean();
  },
  saveBulkQueryProgress(searchJobId, key, queryProgress) {
    return BulkSearchCheckpoint.updateOne({ _id: `${searchJobId}:${key}` }, {
      $setOnInsert: { searchJobId, key }, $set: { queryProgress }
    }, { upsert: true });
  },
  async listEmailCategories(ownerId) {
    const scope = mongoOwner(ownerId);
    const [categories, jobIds] = await Promise.all([Email.distinct('category', scope), Email.distinct('searchJobIds', scope)]);
    const jobCategories = await SearchJob.distinct('category', { _id: { $in: jobIds } });
    return uniqueEmailCategories([...categories, ...jobCategories]);
  },
  async listEmails({ page, limit, forJob = false, ...options }) {
    const filter = await emailFilter(options);
    const fields = `email normalizedEmail emailType sourceUrl discoveredAt verification category country state city ownerId ownerName searchJobIds searchJobId${options.searchJobId || options.category ? ' sourceReferences' : ''}`;
    const [emails, total] = await Promise.all([
      Email.find(filter).select(fields)
        .sort(forJob ? { normalizedEmail: 1 } : { discoveredAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Email.countDocuments(filter)
    ]);
    const jobIds = options.searchJobId ? [options.searchJobId] : emails.flatMap(email => [email.searchJobId, ...(email.searchJobIds || [])]).filter(Boolean);
    const jobs = jobIds.length ? await SearchJob.find({ _id: { $in: [...new Set(jobIds.map(String))] } }).select('category country state city').lean() : [];
    const jobDetails = new Map(jobs.map(job => [String(job._id), job]));
    const categoryKey = emailCategoryKey(options.category);
    return {
      emails: emails.map(({ sourceReferences = [], verification, searchJobId, searchJobIds, category, country, state, city, ...email }) => {
        const memberships = uniqueEmailCategories([category, ...[searchJobId, ...(searchJobIds || [])].map(id => jobDetails.get(String(id))?.category)]);
        const scopedJob = jobDetails.get(String(options.searchJobId));
        email.categories = options.searchJobId ? uniqueEmailCategories([scopedJob?.category || category]) : memberships;
        const source = sourceReferences.find(reference => options.searchJobId ? String(reference.searchJobId) === String(options.searchJobId) :
          categoryKey && emailCategoryKey(jobDetails.get(String(reference.searchJobId))?.category) === categoryKey);
        if (source) email.sourceUrl = source.sourceUrl;
        email.searchLocation = source?.searchLocation || searchLocationOf(jobDetails.get(String(source?.searchJobId)) || scopedJob || { country, state, city });
        if (verification?.provider === verificationProvider) email.verification = verification;
        return forJob ? email : { ...email, category, country, state, city, searchJobIds };
      }),
      total
    };
  },
  async getEmailTargets(ids, ownerId) {
    return Email.find({ _id: { $in: ids }, ...mongoOwner(ownerId) }).select('normalizedEmail ownerId').lean();
  },
  async getEmailVerifications(addresses, ownerId = null) {
    const emails = await Email.find({ normalizedEmail: { $in: addresses }, ownerId }).select('normalizedEmail verification').lean();
    return emails.map(({ normalizedEmail, verification }) => ({ address: normalizedEmail, verification }));
  },
  saveEmailVerifications(results, ownerId = null) {
    if (!results.length) return;
    return Email.bulkWrite(results.map(({ address, verification }) => ({ updateOne: {
      filter: { normalizedEmail: address, ownerId, $or: [
        { 'verification.checkedAt': { $exists: false } }, { 'verification.checkedAt': { $lte: verification.checkedAt } }
      ] },
      update: { $set: { verification } }
    } })));
  },
  async exportEmails(options) {
    return Email.find(await emailFilter(options)).distinct('normalizedEmail');
  },
  deleteEmail: (id, ownerId) => Email.findOneAndDelete({ _id: id, ...mongoOwner(ownerId) }),
  async stats(today, ownerId) {
    const scope = mongoOwner(ownerId);
    const jobs = { ...visibleJobs, ...scope };
    const [totalEmails, totalJobs, emailsToday, recentSearches] = await Promise.all([
      Email.countDocuments(scope), SearchJob.countDocuments(jobs), Email.countDocuments({ ...scope, discoveredAt: { $gte: today } }),
      SearchJob.find(jobs).sort({ createdAt: -1 }).limit(5).lean()
    ]);
    return { totalEmails, totalJobs, emailsToday, recentSearches: recentSearches.map(describeSearchJob) };
  }
};
