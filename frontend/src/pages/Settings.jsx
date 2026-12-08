import { useEffect, useState } from 'react';
import { Alert, Box, Card, CardContent, CircularProgress, Stack, Typography } from '@mui/material';
import { api, errorMessage } from '../api.js';

const labels = {
  searchProvider: 'Website search provider',
  verificationProvider: 'Email verification',
  databaseType: 'Database',
  searxngUrl: 'SearXNG endpoint',
  searchMaxResults: 'Maximum websites per search',
  searchMaxQueries: 'Maximum queries per search',
  searchMaxPagesPerQuery: 'Maximum results pages per query',
  searchMaxRequests: 'Maximum provider requests per search',
  searchMaxCrawlPages: 'Maximum crawl pages per search',
  searchRequestIntervalMs: 'Minimum provider request interval (ms)',
  jobConcurrency: 'Concurrent searches',
  bulkSearchWorkers: 'Parallel bulk crawl workers',
  jobMaxRuntimeMs: 'Search time limit (ms)',
  crawlConcurrency: 'Concurrent website requests',
  crawlTimeoutMs: 'Request timeout (ms)',
  crawlMaxPageBytes: 'Maximum page size (bytes)',
  crawlMaxPagesPerDomain: 'Maximum pages per domain',
  crawlDomainDelayMs: 'Per-domain delay (ms)',
  crawlMaxRedirects: 'Maximum redirects'
};

export default function Settings() {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get('/settings').then(({ data }) => setSettings(data.data)).catch(err => setError(errorMessage(err)));
  }, []);

  return (
    <Stack spacing={3}>
      <Box className="page-heading"><Box><Typography variant="h4">Settings</Typography><Typography color="text.secondary" sx={{ mt: 0.6 }}>Runtime search and crawling configuration.</Typography></Box></Box>
      {error && <Alert severity="error">{error}</Alert>}
      <Card className="panel-card"><CardContent>
        <Typography variant="h6" fontWeight={700}>Search & crawl configuration</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>Values are read from backend environment variables and are read-only here.</Typography>
        {settings ? <Box className="settings-grid">{Object.entries(labels).filter(([key]) => settings[key] != null || key === 'verificationProvider').map(([key, label]) => <Box className="setting-item" key={key}><Typography variant="body2" color="text.secondary">{label}</Typography><Typography fontWeight={650}>{key === 'searchMaxResults' && !settings[key] ? 'Unlimited' : settings[key] ?? 'Setup required'}</Typography></Box>)}</Box> : <Box className="center-state"><CircularProgress /></Box>}
      </CardContent></Card>
      <Alert severity="info">
        Local email verification checks DNS and connects to the recipient’s mail server over SMTP. Catch-all and inconclusive answers have separate statuses.
      </Alert>
    </Stack>
  );
}
