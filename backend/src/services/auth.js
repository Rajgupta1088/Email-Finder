import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { z } from 'zod';
import mongoose from 'mongoose';
import { config, readLocalExaEncryptionSecret } from '../config.js';

const derive = promisify(scrypt);
const cookie = 'finder_session';
const lifetime = 12 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.onRender || process.env.AUTH_SECURE_COOKIE === 'true', path: '/api' };
const digest = value => createHash('sha256').update(value).digest('hex');
const token = req => /(?:^|;\s*)finder_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
const passwordHash = async (password, salt = randomBytes(16).toString('hex')) =>
  salt + ':' + (await derive(password, salt, 64)).toString('hex');
const publicUser = ({ email, role, exaCredential }) => ({ email, role,
  ...(role === 'user' && { exaKeyConfigured: Boolean(exaCredential) }) });
const managedUser = ({ username, email, role }) => ({
  id: username, email: email ?? null, role, ...(email ? {} : { legacyUsername: username })
});
const emailAddress = z.string().trim().max(254).email().transform(value => value.toLowerCase());
const credentials = z.object({
  email: emailAddress,
  password: z.string().min(12).max(128)
});
const loginCredentials = credentials.extend({ rememberMe: z.boolean().optional().default(true) });
const accountId = z.string().min(1).max(80);
const emailAssignment = z.object({ id: accountId, email: emailAddress });
const accountDeletion = z.object({ ids: z.array(accountId).min(1) });
const adminAccountId = 'superadmin';
const defaultAdminEmail = 'admin@emailmarketing.test';

let authStore;

export function exaKeyRequired() {
  return Object.assign(new Error('Add your Exa API key to start a search.'), { status: 409, code: 'EXA_KEY_REQUIRED', expose: true });
}

function exaEncryptionKey() {
  if (!config.exaKeyEncryptionSecret && !config.onRender && config.nodeEnv === 'development') {
    const secret = readLocalExaEncryptionSecret();
    if (Buffer.from(secret, 'base64').length === 32) config.exaKeyEncryptionSecret = secret;
  }
  const key = Buffer.from(config.exaKeyEncryptionSecret, 'base64');
  if (key.length !== 32) throw Object.assign(new Error('Exa key storage is unavailable. Contact your administrator.'),
    { status: 503, code: 'EXA_KEY_STORAGE_UNAVAILABLE', expose: true });
  return key;
}

export async function getUserExaKey(username) {
  const credential = (await authStore?.findAccount(username))?.exaCredential;
  if (!credential) throw exaKeyRequired();
  const encryptionKey = exaEncryptionKey();
  try {
    const [iv, tag, data] = credential.split('.').map(value => Buffer.from(value, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, iv);
    decipher.setAAD(Buffer.from(username));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw exaKeyRequired();
  }
}
export async function initializeAuth() {
  const collection = mongoose.connection.readyState === 1 ? mongoose.connection.collection('finder_users') : null;
  if (config.onRender && !collection) throw new Error('MongoDB is required for Render authentication.');
  const sessions = collection && mongoose.connection.collection('finder_sessions');
  const memory = config.databaseFile === ':memory:';
  const folder = memory || config.onRender ? null : dirname(config.databaseFile);
  if (folder) await mkdir(folder, { recursive: true });
  const database = collection ? null : new DatabaseSync(memory ? ':memory:' : join(folder, 'finder-auth.sqlite'));
  if (database) {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, hash TEXT NOT NULL, role TEXT NOT NULL, email TEXT);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL);
      BEGIN IMMEDIATE;
    `);
    try {
      if (!database.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'email')) {
        database.exec('ALTER TABLE users ADD COLUMN email TEXT');
      }
      if (!database.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'exaCredential')) {
        database.exec('ALTER TABLE users ADD COLUMN exaCredential TEXT');
      }
      database.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email); COMMIT;');
    } catch (error) {
      database.exec('ROLLBACK');
      database.close();
      throw error;
    }
  } else {
    await collection.createIndex({ username: 1 }, { unique: true });
    await collection.createIndex({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
    await sessions.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  }
  // The original account key keeps existing session references valid across the migration.
  const findAccount = username => collection ? collection.findOne({ username }) : database.prepare('SELECT * FROM users WHERE username=?').get(username);
  const findEmail = email => collection ? collection.findOne({ email }) : database.prepare('SELECT * FROM users WHERE email=?').get(email);
  const insert = async user => {
    if (collection) {
      try { await collection.insertOne(user); return true; }
      catch (error) { if (error.code === 11000) return false; throw error; }
    }
    return database.prepare('INSERT OR IGNORE INTO users (username, hash, role, email) VALUES (?,?,?,?)')
      .run(user.username, user.hash, user.role, user.email).changes > 0;
  };
  const assignEmail = async (username, email) => {
    if (collection) {
      try {
        const result = await collection.updateOne({ username, email: null }, { $set: { email } });
        return result.modifiedCount > 0;
      } catch (error) {
        if (error.code === 11000) return false;
        throw error;
      }
    }
    return database.prepare('UPDATE OR IGNORE users SET email = ? WHERE username = ? AND email IS NULL')
      .run(email, username).changes > 0;
  };

  const admin = await findAccount(adminAccountId);
  const adminEmail = admin?.email || emailAddress.parse(process.env.SUPER_ADMIN_EMAIL?.trim() || defaultAdminEmail);
  if (admin && !admin.email) {
    if (!await assignEmail(adminAccountId, adminEmail) && (await findAccount(adminAccountId))?.email !== adminEmail) {
      throw new Error('The configured Super Admin email is already assigned to another account.');
    }
  } else if (!admin) {
    let password = process.env.SUPER_ADMIN_PASSWORD;
    if (config.onRender && !password) throw new Error('Set SUPER_ADMIN_PASSWORD before first startup on Render.');
    if (!password && folder) {
      const path = join(folder,'super-admin-credentials.txt');
      try { await writeFile(path, randomBytes(24).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      password = (await readFile(path, 'utf8')).trim();
    }
    if (password) {
      credentials.parse({ email: adminEmail, password });
      if (!await insert({ username: adminAccountId, email: adminEmail, hash: await passwordHash(password), role: 'superadmin' })
          && !await findAccount(adminAccountId)) {
        throw new Error('The configured Super Admin email is already assigned to another account.');
      }
    }
  }
  const legacyAccounts = collection ? await collection.find({ email: null }, { projection: { username: 1 } }).toArray()
    : database.prepare('SELECT username FROM users WHERE email IS NULL').all();
  for (const { username } of legacyAccounts) {
    const parsed = emailAddress.safeParse(username);
    if (parsed.success) await assignEmail(username, parsed.data);
  }
  authStore = {
    findEmail, findAccount, insert, assignEmail,
    saveExaKey: (username, exaCredential) => collection ? collection.updateOne({ username, role: 'user' }, { $set: { exaCredential } }) :
      database.prepare('UPDATE users SET exaCredential = ? WHERE username = ? AND role = ?').run(exaCredential, username, 'user'),
    close: () => database?.close(),
    list: () => collection ? collection.find({}, { projection: { _id: 0, username: 1, email: 1, role: 1 } }).sort({ email: 1, username: 1 }).toArray()
      : database.prepare('SELECT username, email, role FROM users ORDER BY email, username').all(),
    async deleteUsers(ids) {
      if (collection) {
        const username = { $in: ids };
        if (await collection.findOne({ username, role: { $ne: 'user' } }, { projection: { _id: 1 } })) return null;
        return (await collection.deleteMany({ username, role: 'user' })).deletedCount;
      }
      const placeholders = ids.map(() => '?').join(', ');
      if (database.prepare(`SELECT 1 FROM users WHERE username IN (${placeholders}) AND role <> 'user'`).get(...ids)) return null;
      return database.prepare(`DELETE FROM users WHERE username IN (${placeholders}) AND role = 'user'`).run(...ids).changes;
    },
    async start(id, username) {
      const expiry = Date.now()+lifetime;
      if (sessions) await sessions.insertOne({_id:id,username,expires:new Date(expiry)});
      else {
        database.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
        database.prepare('INSERT INTO sessions VALUES (?,?,?)').run(id,username,expiry);
      }
    },
    async user(id) {
      const session = sessions ? await sessions.findOne({_id:id,expires:{$gt:new Date()}})
        : database.prepare('SELECT username FROM sessions WHERE id=? AND expires>?').get(id,Date.now());
      return session ? findAccount(session.username) : null;
    },
    end: id => sessions ? sessions.deleteOne({_id:id}) : database.prepare('DELETE FROM sessions WHERE id=?').run(id)
  };
}

export function disconnectAuth() {
  authStore?.close();
  authStore = undefined;
}

export const authRoutes = Router();
const deny = (res, status, message) => res.status(status).json({ success:false, error:{ message } });
export function protectWrites(req,res,next) {
  if (!['GET','HEAD','OPTIONS'].includes(req.method) && req.get('X-Finder-Request') !== '1') return deny(res,403,'Request verification failed.');
  next();
}
export async function requireUser(req,res,next) {
  res.set('Cache-Control', 'no-store');
  try {
    const id = token(req);
    if (!id) return deny(res,401,'Sign in to continue.');
    if (!authStore) return deny(res,503,'Login storage is unavailable.');
    req.user = await authStore.user(digest(id));
    if (!req.user?.email) return deny(res,401,'Sign in to continue.');
    next();
  } catch(error) { next(error); }
}
export const requireAdmin = (req,res,next) => req.user.role === 'superadmin' ? next() : deny(res,403,'Super Admin access is required.');

const attempts = new Map();
authRoutes.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
authRoutes.post('/login', async (req,res,next) => {
  try {
    if (!authStore) return deny(res,503,'Login storage is unavailable.');
    const { email, password, rememberMe } = loginCredentials.parse(req.body);
    const now = Date.now();
    for (const [ip, window] of attempts) if (window.until <= now) attempts.delete(ip);
    const key = req.ip;
    if (!attempts.has(key) && attempts.size >= 5000) return deny(res,429,'Too many login attempts. Try again later.');
    const window = attempts.get(key) || {count:0,until:now+15*60*1000};
    if (window.count >= 10) return deny(res,429,'Too many login attempts. Try again later.');
    window.count++;
    attempts.set(key,window);
    const user = await authStore.findEmail(email);
    const expected = user?.hash || '0'.repeat(32)+':'+ '0'.repeat(128);
    const actual = await passwordHash(password, expected.split(':')[0]);
    if (!timingSafeEqual(Buffer.from(expected),Buffer.from(actual)) || !user) return deny(res,401,'Incorrect email or password.');
    attempts.delete(key);
    const previous = token(req);
    if (previous) await authStore.end(digest(previous));
    const id = randomBytes(32).toString('hex');
    await authStore.start(digest(id), user.username);
    res.cookie(cookie, id, { ...cookieOptions, ...(rememberMe ? { maxAge: lifetime } : {}) })
      .json({ success: true, data: publicUser(user) });
  } catch(error) { next(error); }
});
authRoutes.get('/me',requireUser,(req,res)=>res.json({success:true,data:publicUser(req.user)}));
authRoutes.put('/exa-key', requireUser, async (req, res, next) => {
  try {
    if (req.user.role !== 'user') return deny(res, 403, 'Super Admin keys are configured on the server.');
    const { key } = z.object({ key: z.string().trim().min(10).max(512).regex(/^[\x21-\x7e]+$/, 'Enter a single Exa API key.') }).parse(req.body);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', exaEncryptionKey(), iv);
    cipher.setAAD(Buffer.from(req.user.username));
    const encrypted = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
    const credential = [iv, cipher.getAuthTag(), encrypted].map(bytes => bytes.toString('base64url')).join('.');
    const result = await authStore.saveExaKey(req.user.username, credential);
    if ((result.matchedCount ?? result.changes) !== 1) return deny(res, 401, 'Sign in to continue.');
    res.json({ success: true, data: { exaKeyConfigured: true } });
  } catch (error) { next(error); }
});
authRoutes.post('/logout',async (req,res,next)=>{
  try {
    const id=token(req);
    if(id && authStore) await authStore.end(digest(id));
    res.clearCookie(cookie,cookieOptions).json({success:true});
  } catch(error){next(error);}
});
authRoutes.get('/users',requireUser,requireAdmin,async (_req,res,next)=>{
  try {res.json({success:true,data:(await authStore.list()).map(managedUser)});} catch(error){next(error);}
});
authRoutes.post('/users',requireUser,requireAdmin,async (req,res,next)=>{
  try {
    const { email, password } = credentials.parse(req.body);
    const user = { username: randomUUID(), email, hash: await passwordHash(password), role: 'user' };
    if(!await authStore.insert(user)) return deny(res,409,'This email is already assigned to an account.');
    res.status(201).json({success:true,data:managedUser(user)});
  } catch(error){next(error);}
});
authRoutes.delete('/users', requireUser, requireAdmin, async (req, res, next) => {
  try {
    const { ids } = accountDeletion.parse(req.body);
    const uniqueIds = [...new Set(ids)];
    const protectedMessage = 'Super Admin accounts cannot be deleted.';
    if (uniqueIds.includes(adminAccountId) || uniqueIds.includes(req.user.username)) return deny(res, 403, protectedMessage);
    // Sessions resolve the account on each request, so deletion immediately removes access.
    const deleted = await authStore.deleteUsers(uniqueIds);
    if (deleted === null) return deny(res, 403, protectedMessage);
    res.json({ success: true, data: { deleted } });
  } catch (error) { next(error); }
});
authRoutes.patch('/users/email', requireUser, requireAdmin, async (req, res, next) => {
  try {
    const { id, email } = emailAssignment.parse(req.body);
    const user = await authStore.findAccount(id);
    if (!user) return deny(res, 404, 'Account not found.');
    if (user.email) return deny(res, 409, 'This account already has a login email.');
    if (!await authStore.assignEmail(id, email)) return deny(res, 409, 'The email or account is already assigned.');
    res.json({ success: true, data: managedUser({ ...user, email }) });
  } catch (error) { next(error); }
});
