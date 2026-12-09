import mongoose from 'mongoose';
import { historyCutoff, retentionDays } from './policy.js';

const { Schema, model } = mongoose;
const configSchema = new Schema({ _id: String, revision: Number, document: Schema.Types.Mixed }, { versionKey: false });
const historySchema = new Schema({
  _id: String,
  targetId: String,
  url: String,
  timestamp: Date,
  source: String,
  status: String,
  httpStatusCode: Number,
  responseTimeMs: Number,
  success: Boolean,
  errorMessage: String,
  attemptNumber: Number
}, { versionKey: false });
historySchema.index({ timestamp: 1 }, { expireAfterSeconds: retentionDays * 86400 });
historySchema.index({ success: 1, timestamp: -1, _id: -1 });
historySchema.index({ timestamp: -1, _id: -1 });
const Configuration = model('KeepAliveConfiguration', configSchema);
const History = model('KeepAliveHistory', historySchema);

export async function initializeKeepAliveIndexes() {
  await History.init();
}

export const mongoKeepAliveStore = {
  async readConfiguration() {
    const record = await Configuration.findById('keepalive').lean();
    return record?.document ?? null;
  },
  async saveConfiguration(previousRevision, document) {
    try {
      const result = await Configuration.updateOne(
        { _id: 'keepalive', revision: previousRevision },
        { $set: { revision: document.revision, document } },
        { upsert: previousRevision === 0 }
      );
      return Boolean(result.matchedCount || result.upsertedCount);
    } catch (error) {
      if (error.code === 11000) return false;
      throw error;
    }
  },
  async recordAttempts(records) {
    if (!records.length) return;
    // Each item has a deterministic primary key. Concurrent retries may race the upsert.
    try {
      await History.bulkWrite(records.map(record => ({
        updateOne: { filter: { _id: record._id }, update: { $setOnInsert: record }, upsert: true }
      })), { ordered: false });
    } catch (error) {
      if (!error.writeErrors?.length || error.writeConcernErrors?.length ||
          error.result?.getWriteConcernError?.() || error.writeErrors.some(entry => entry.code !== 11000)) throw error;
    }
  },
  async listHistory({ from, to, success, page, limit }) {
    const filter = { timestamp: { $gte: new Date(latestCutoff(from)) } };
    if (to) filter.timestamp.$lt = new Date(to);
    if (success !== undefined) filter.success = success;
    const [items, total] = await Promise.all([
      History.find(filter).sort({ timestamp: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      History.countDocuments(filter)
    ]);
    return { items, total, page, limit };
  },
  async summarize() {
    return History.aggregate([
      { $match: { timestamp: { $gte: new Date(historyCutoff()) } } },
      { $sort: { timestamp: -1, _id: -1 } },
      { $group: {
        _id: { targetId: '$targetId', url: '$url' },
        count: { $sum: 1 },
        successes: { $sum: { $cond: ['$success', 1, 0] } },
        responseTimeTotal: { $sum: '$responseTimeMs' },
        lastSuccess: { $max: { $cond: ['$success', '$timestamp', null] } },
        latest: { $first: { timestamp: '$timestamp', httpStatusCode: '$httpStatusCode',
          responseTimeMs: '$responseTimeMs', success: '$success' } }
      } },
      { $project: { _id: 0, targetId: '$_id.targetId', url: '$_id.url', count: 1,
        successes: 1, responseTimeTotal: 1, lastSuccess: 1, latest: 1 } }
    ]);
  }
};

function latestCutoff(from) {
  const cutoff = historyCutoff();
  return from && from > cutoff ? from : cutoff;
}

export function createSqliteKeepAliveStore(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS keepalive_configuration (
      id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL, document TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS keepalive_history (
      id TEXT PRIMARY KEY, target_id TEXT NOT NULL, url TEXT NOT NULL, timestamp TEXT NOT NULL,
      success INTEGER NOT NULL, response_time INTEGER NOT NULL, document TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS keepalive_history_timestamp ON keepalive_history(timestamp DESC, id DESC);
    CREATE INDEX IF NOT EXISTS keepalive_history_success ON keepalive_history(success, timestamp DESC, id DESC);
  `);
  return {
    readConfiguration() {
      const row = db.prepare('SELECT document FROM keepalive_configuration WHERE id = 1').get();
      return row ? JSON.parse(row.document) : null;
    },
    saveConfiguration(previousRevision, document) {
      const args = [document.revision, JSON.stringify(document)];
      const result = previousRevision === 0
        ? db.prepare('INSERT INTO keepalive_configuration VALUES (1, ?, ?) ON CONFLICT DO NOTHING').run(...args)
        : db.prepare('UPDATE keepalive_configuration SET revision = ?, document = ? WHERE id = 1 AND revision = ?')
          .run(...args, previousRevision);
      return result.changes > 0;
    },
    recordAttempts(records) {
      const insert = db.prepare('INSERT INTO keepalive_history VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
      transaction(() => {
        db.prepare('DELETE FROM keepalive_history WHERE timestamp < ?').run(historyCutoff());
        for (const record of records) insert.run(record._id, record.targetId, record.url, record.timestamp,
          Number(record.success), record.responseTimeMs, JSON.stringify(record));
      });
    },
    listHistory({ from, to, success, page, limit }) {
      let where = 'WHERE timestamp >= ?';
      const args = [latestCutoff(from)];
      if (to) {
        where += ' AND timestamp < ?';
        args.push(to);
      }
      if (success !== undefined) {
        where += ' AND success = ?';
        args.push(Number(success));
      }
      const { total } = db.prepare(`SELECT count(*) AS total FROM keepalive_history ${where}`).get(...args);
      const items = db.prepare(`SELECT document FROM keepalive_history ${where}
        ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit)
        .map(({ document }) => JSON.parse(document));
      return { items, total, page, limit };
    },
    summarize() {
      return db.prepare(`
        WITH ranked AS (
          SELECT *, row_number() OVER (PARTITION BY target_id, url ORDER BY timestamp DESC, id DESC) AS position
          FROM keepalive_history WHERE timestamp >= ?
        )
        SELECT target_id AS targetId, url, count(*) AS count, sum(success) AS successes,
          sum(response_time) AS responseTimeTotal, max(CASE WHEN success THEN timestamp END) AS lastSuccess,
          max(CASE WHEN position = 1 THEN document END) AS latest
        FROM ranked GROUP BY target_id, url
      `).all(historyCutoff()).map(({ latest, ...group }) => {
        const { timestamp, httpStatusCode, responseTimeMs, success } = JSON.parse(latest);
        return { ...group, latest: { timestamp, httpStatusCode, responseTimeMs, success } };
      });
    }
  };
}
