import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Stack, TextField, Typography } from '@mui/material';
import { api, searchError } from '../api.js';
import { extractResearchText } from '../research.js';
import { ResearchEmailList } from './GoogleResearch.jsx';

export default function GoogleResultReader({ query }) {
  const [limit, setLimit] = useState('3');
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const request = useRef(null);
  const maxPages = Number(limit);
  const validLimit = Number.isInteger(maxPages) && maxPages >= 1 && maxPages <= 10;
  const summary = report?.query === query ? report : null;
  const rawText = useMemo(() => summary?.results.map(({ url, title, snippet }) =>
    [url, title, snippet].filter(Boolean).join('\n')).join('\n\n') || '', [summary]);
  const emails = useMemo(() => extractResearchText(rawText).emails, [rawText]);

  useEffect(() => () => request.current?.abort(), []);

  async function readResults() {
    if (request.current || query.length < 2 || !validLimit) return;
    const controller = new AbortController();
    request.current = controller;
    setReading(true);
    setError('');
    setReport(null);
    try {
      const { data } = await api.post('/search/google-results', { query, maxPages }, { signal: controller.signal, timeout: 125000 });
      setReport({ query, ...data.data });
    } catch (cause) {
      if (!controller.signal.aborted) setError(searchError(cause));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setReading(false);
    }
  }

  return <Stack spacing={1.5}>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField size="small" label="Maximum Google pages" type="number" value={limit} disabled={reading}
        inputProps={{ min: 1, max: 10, step: 1 }} error={!validLimit}
        onChange={event => setLimit(event.target.value)} />
      <Button type="button" variant="outlined" disabled={reading || !validLimit || query.length < 2} onClick={readResults}>
        {reading ? 'Reading Google results…' : 'Extract emails from Google results'}
      </Button>
    </Stack>
    {!validLimit && <Typography variant="body2" color="error">Enter 1 to 10 pages.</Typography>}
    {error && <Alert severity="error">{error}</Alert>}
    {summary && <>
      <Typography variant="body2" color="text.secondary" role="status">
        {summary.pagesRead} Google pages read · {summary.results.length} results · {emails.length} emails found in result text
      </Typography>
      {summary.warning && <Alert severity="warning">{summary.warning}</Alert>}
      {emails.length > 0 && <ResearchEmailList emails={emails} label="Emails found in Google result text" />}
      {rawText && <Box component="details">
        <Typography component="summary" variant="body2">View result text and source links</Typography>
        <TextField label="Google result text" fullWidth multiline maxRows={10} value={rawText}
          slotProps={{ input: { readOnly: true } }} sx={{ mt: 1.5 }} />
      </Box>}
    </>}
  </Stack>;
}
