// Hostinger loads this file with require(). Keep the ESM application behind import().
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { homedir } = require('node:os');
const { join } = require('node:path');

// Reuse the original ZIP deployment's persistent database and encryption key.
const dir = join(homedir(), '.email-finder-data');
mkdirSync(dir, { recursive: true, mode: 0o700 });
process.env.DATABASE_FILE = join(dir, 'email-finder.sqlite');
process.env.AUTH_SECURE_COOKIE = 'true';
process.env.NODE_ENV = 'production';
const file = join(dir, 'exa.key');
try {
  writeFileSync(file, randomBytes(32).toString('base64'), { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
process.env.EXA_KEY_ENCRYPTION_SECRET = readFileSync(file, 'utf8').trim();
void import('./backend/src/server.js');
