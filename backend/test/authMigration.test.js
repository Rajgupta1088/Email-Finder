import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scryptSync } from 'node:crypto';
import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { initializeAuth, disconnectAuth } from '../src/services/auth.js';

test('email sign-in migrates the Super Admin and keeps older users and passwords', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'email-cms-auth-'));
  const file = join(folder, 'finder-auth.sqlite');
  const database = new DatabaseSync(file);
  database.exec('CREATE TABLE users (username TEXT PRIMARY KEY, hash TEXT NOT NULL, role TEXT NOT NULL)');
  const addAccount = database.prepare('INSERT INTO users VALUES (?,?,?)');
  const password = 'legacy-operator-password';
  const salt = 'abcdef0123456789abcdef0123456789';
  const hash = salt + ':' + scryptSync(password, salt, 64).toString('hex');
  addAccount.run('superadmin', hash, 'superadmin');
  addAccount.run('operator', hash, 'user');
  addAccount.run('other@example.test', hash, 'user');
  database.close();
  config.databaseFile = join(folder, 'email-finder.sqlite');
  process.env.SUPER_ADMIN_EMAIL = 'Admin@Example.TEST';
  process.env.SUPER_ADMIN_PASSWORD = 'an-unrelated-password';
  t.after(() => {
    disconnectAuth();
    rmSync(file, { force: true });
    rmdirSync(folder);
  });
  await initializeAuth();
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const base = 'http://127.0.0.1:' + server.address().port + '/api/auth';
    const headers = { 'Content-Type': 'application/json', 'X-Finder-Request': '1' };
    const signIn = email => fetch(base + '/login', { method: 'POST', headers, body: JSON.stringify({ email, password }) });
    assert.equal((await signIn('superadmin')).status, 400);
    const admin = await signIn('ADMIN@example.test');
    assert.equal(admin.status, 200);
    assert.deepEqual((await admin.json()).data, { email: 'admin@example.test', role: 'superadmin' });
    assert.equal((await signIn('other@example.test')).status, 200);
    const adminHeaders = { ...headers, cookie: admin.headers.get('set-cookie').split(';')[0] };
    const accounts = await fetch(base + '/users', { headers: adminHeaders });
    assert.ok((await accounts.json()).data.some(account => account.legacyUsername === 'operator' && account.email === null));
    const assign = email => fetch(base + '/users/email', {
      method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ id: 'operator', email })
    });
    assert.equal((await assign('OTHER@example.test')).status, 409);
    assert.equal((await assign('operator@example.test')).status, 200);
    assert.equal((await signIn('operator@example.test')).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
