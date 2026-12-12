import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, CircularProgress, Divider, Stack, TextField, Typography } from '@mui/material';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import { api, searchError } from '../api.js';

export default function PlacesSearch({ onScanWebsites }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  async function search(text, pageToken, page = 1) {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setLoading(true);
    setError('');
    if (!pageToken) setResult(null);
    try {
      const { data } = await api.post('/places/search', { query: text, pageToken },
        { signal: controller.signal, timeout: 30000 });
      if (!controller.signal.aborted) setResult({ ...data.data, query: text, page });
    } catch (err) {
      if (!controller.signal.aborted) setError(searchError(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const submit = event => {
    event.preventDefault();
    if (!loading && query.trim().length >= 2) void search(query.trim());
  };

  return <Stack spacing={2.2}>
    <Stack component="form" spacing={2} onSubmit={submit}>
      <TextField required label="Business and location" placeholder="e.g. Logistics companies in Moscow"
        value={query} onChange={event => setQuery(event.target.value)} disabled={loading}
        inputProps={{ minLength: 2, maxLength: 500 }} />
      <Button type="submit" variant="contained" size="large" disabled={loading || query.trim().length < 2}
        startIcon={loading ? <CircularProgress size={18} color="inherit" /> : <SearchRoundedIcon />}>
        {loading ? 'Searching Google Places…' : 'Find businesses'}
      </Button>
      <Typography variant="caption" color="text.secondary">
        Google Maps shows up to 20 businesses per page and includes website links where available. <Link to="/places-information">Places terms and privacy</Link>
      </Typography>
    </Stack>
    {error && <Alert severity="error">{error}</Alert>}
    {result && <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 2 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ mb: 1.5 }}>
        <Typography fontWeight={700}>{result.query}</Typography>
        <Typography variant="caption" sx={{ color: '#5e5e5e', fontWeight: 500 }} translate="no" noWrap>Google Maps</Typography>
      </Stack>
      {result.places.length > 0 && <Typography variant="body2" color="text.secondary" role="status" sx={{ mb: 1 }}>
        Page {result.page} · {result.places.length} {result.places.length === 1 ? 'business' : 'businesses'}
      </Typography>}
      {result.places.some(place => place.websiteUrl) && <Button type="button" size="small" onClick={onScanWebsites}
        sx={{ mb: 1.5 }}>Open Website Emails</Button>}
      {result.places.length === 0 && <Typography color="text.secondary">Google Places returned no matching businesses.</Typography>}
      {result.places.map((place, index) => <Fragment key={place.id}>
        {index > 0 && <Divider sx={{ my: 1.5 }} />}
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'start' }} gap={0.75}>
          <Box sx={{ minWidth: 0 }}>
            <Typography fontWeight={650}>{place.name || 'Business'}</Typography>
            {place.address && <Typography variant="body2" color="text.secondary">{place.address}</Typography>}
            {place.attributions.map((attribution, index) => (
              <Typography key={index} display="block" variant="caption" color="text.secondary">
                {attribution.url ? <a href={attribution.url} target="_blank" rel="noreferrer">{attribution.name}</a> : attribution.name}
              </Typography>
            ))}
          </Box>
          {place.websiteUrl ? <Button href={place.websiteUrl} target="_blank" rel="noreferrer" size="small" sx={{ flexShrink: 0 }}>
            Open website
          </Button> : <Typography variant="caption" color="text.secondary">Website unavailable</Typography>}
        </Stack>
      </Fragment>)}
      {result.nextPageToken && <Button size="small" variant="outlined" sx={{ mt: 2 }} disabled={loading}
        onClick={() => search(result.query, result.nextPageToken, result.page + 1)}>
        {loading ? 'Loading…' : 'Next results'}
      </Button>}
    </Box>}
  </Stack>;
}
