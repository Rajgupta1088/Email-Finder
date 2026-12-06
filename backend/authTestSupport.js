import assert from 'node:assert/strict';
import { config } from './src/config.js';
import { initializeAuth } from './src/services/auth.js';

const password = 'isolated-test-password';
export async function testAdmin(baseUrl) {
  config.databaseFile = ':memory:';
  process.env.SUPER_ADMIN_EMAIL = 'admin@emailmarketing.test';
  process.env.SUPER_ADMIN_PASSWORD = password;
  await initializeAuth();
  const response = await fetch(baseUrl + '/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Finder-Request': '1' },
    body: JSON.stringify({ email: 'admin@emailmarketing.test', password })
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return (url, options = {}) => fetch(url, { ...options, headers: { ...options.headers, cookie, 'X-Finder-Request': '1' } });
}
