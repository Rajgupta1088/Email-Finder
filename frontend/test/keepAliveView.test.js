import assert from 'node:assert/strict';
import test from 'node:test';
import { historyParams, monitoringStatus, targetStatus } from '../src/pages/keepAliveView.js';

test('history filters convert both inclusive calendar dates to UTC query boundaries', () => {
  const params = historyParams({ from: '2026-12-09', to: '2026-12-09', status: 'failure' }, 2);
  assert.equal(params.page, 2);
  assert.equal(params.status, 'failure');
  assert.equal(params.from, new Date(2026, 11, 9).toISOString());
  assert.equal(params.to, new Date(2026, 11, 10).toISOString());
});

test('pending changes take precedence over local disable and old GitHub reports show a warning', () => {
  const data = {
    settings: { enabled: false, defaultIntervalMinutes: 10 },
    sync: { state: 'pending' },
    targets: [{ enabled: true }]
  };
  assert.deepEqual(monitoringStatus(data), ['Sync pending', 'partial']);
  data.sync = { state: 'published', reportingConfigured: true, lastReportAt: '2026-12-09T10:00:00Z' };
  assert.deepEqual(monitoringStatus(data), ['Disabled', '']);
  data.settings.enabled = true;
  assert.deepEqual(monitoringStatus(data, Date.parse('2026-12-09T10:35:00Z')), ['Awaiting reports', 'partial']);
  assert.deepEqual(monitoringStatus(data, Date.parse('2026-12-09T10:10:00Z')), ['Reporting', 'completed']);
});

test('target indicators distinguish disabled, untested, failed, overdue and healthy', () => {
  const settings = { enabled: true, defaultIntervalMinutes: 10 };
  const timestamp = '2026-12-09T10:00:00Z';
  const now = Date.parse('2026-12-09T10:35:00Z');
  assert.deepEqual(targetStatus({ enabled: false }, settings, now), ['Disabled', '']);
  assert.deepEqual(targetStatus({ enabled: true }, settings, now), ['Awaiting check', 'partial']);
  assert.deepEqual(targetStatus({ enabled: true, latest: { success: false, timestamp } }, settings, now), ['Failed', 'failed']);
  assert.deepEqual(targetStatus({ enabled: true, latest: { success: true, timestamp } }, settings, now), ['Check overdue', 'partial']);
  assert.deepEqual(targetStatus({ enabled: true, intervalMinutes: 60, latest: { success: true, timestamp } }, settings, now), ['Healthy', 'completed']);
});
