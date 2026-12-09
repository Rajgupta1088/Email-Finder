export function historyParams({ status, from, to }, page) {
  const boundary = (value, extraDays = 0) => {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day + extraDays).toISOString();
  };
  return {
    page, status: status || undefined,
    from: from ? boundary(from) : undefined,
    to: to ? boundary(to, 1) : undefined
  };
}

export function monitoringStatus({ settings, sync, targets }, now = Date.now()) {
  if (sync.state === 'pending') return ['Sync pending', 'partial'];
  if (!settings.enabled) return ['Disabled', ''];
  const active = targets.filter(target => target.enabled);
  if (!active.length) return ['No enabled targets', 'partial'];
  if (!sync.reportingConfigured) return ['Reports unconfigured', 'partial'];
  const longest = Math.max(...active.map(target => target.intervalMinutes ?? settings.defaultIntervalMinutes));
  if (!sync.lastReportAt || now - Date.parse(sync.lastReportAt) > (longest * 2 + 10) * 60000) {
    return ['Awaiting reports', 'partial'];
  }
  return ['Reporting', 'completed'];
}

export function targetStatus(target, settings, now = Date.now()) {
  if (!target.enabled || !settings.enabled) return ['Disabled', ''];
  if (!target.latest) return ['Awaiting check', 'partial'];
  if (!target.latest.success) return ['Failed', 'failed'];
  const interval = target.intervalMinutes ?? settings.defaultIntervalMinutes;
  return now - Date.parse(target.latest.timestamp) > (2 * interval + 10) * 60000
    ? ['Check overdue', 'partial']
    : ['Healthy', 'completed'];
}
