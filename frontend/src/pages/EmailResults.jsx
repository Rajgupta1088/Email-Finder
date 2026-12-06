import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  Alert, Box, Button, Card, CardContent, Checkbox, Chip, CircularProgress, FormControl, InputLabel,
  MenuItem, Select, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Typography
} from '@mui/material';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import { api, errorMessage } from '../api.js';

const verificationLabels = {
  verified: ['Verified', 'success'], invalid: ['Invalid', 'error'], catch_all: ['Catch-all', 'warning'],
  risky: ['Risky', 'warning'], unknown: ['Unknown', 'default'], unverified: ['Unverified', 'default']
};

export default function EmailResults() {
  const { jobId } = useParams();
  const [searchParams] = useSearchParams();
  const searchJobId = jobId || searchParams.get('jobId') || '';
  const [emails, setEmails] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [search, setSearch] = useState('');
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('');
  const [emailType, setEmailType] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [verificationBatchSize, setVerificationBatchSize] = useState(8);
  const [verifying, setVerifying] = useState(false);
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const activeCategory = searchJobId ? '' : category;

  const refresh = useCallback(async signal => {
    setLoading(true);
    setError('');
    try {
      const path = searchJobId ? `/search/${searchJobId}/emails` : '/emails';
      const { data } = await api.get(path, { signal, params: { page: pagination.page, limit: 100, search: search || undefined,
        category: activeCategory || undefined, emailType: emailType || undefined, verificationStatus: verificationStatus || undefined } });
      if (signal?.aborted) return;
      setEmails(data.data.emails);
      setPagination(data.data.pagination);
      setSelected([]);
    } catch (err) {
      if (!signal?.aborted) setError(errorMessage(err));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [activeCategory, emailType, pagination.page, search, searchJobId, verificationStatus]);

  const refreshCategories = useCallback(async signal => {
    const { data } = await api.get('/emails/categories', { signal });
    if (!signal?.aborted) setCategories(data.data.categories);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    if (searchJobId) return undefined;
    const controller = new AbortController();
    refreshCategories(controller.signal).catch(err => {
      if (!controller.signal.aborted) setError(errorMessage(err));
    });
    return () => controller.abort();
  }, [refreshCategories, searchJobId]);
  useEffect(() => {
    api.get('/settings').then(({ data }) => {
      const size = data.data.verificationBatchSize;
      if (Number.isInteger(size) && size > 0) setVerificationBatchSize(size);
    }).catch(() => {});
  }, []);

  const categoryGroups = useMemo(() => {
    const names = new Map(categories.map(name => [name.toLowerCase(), name]));
    const groups = new Map();
    for (const item of emails) {
      const labels = activeCategory ? [activeCategory] : item.categories?.length ? item.categories : [item.category || ''];
      for (const label of labels) {
        const key = label.toLowerCase();
        if (!groups.has(key)) groups.set(key, { key, name: names.get(key) || label || 'Uncategorized', items: [] });
        groups.get(key).items.push(item);
      }
    }
    return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [activeCategory, categories, emails]);

  const allOnPageSelected = emails.length > 0 && emails.every(item => selected.includes(item._id));
  const selectedEmails = useMemo(() => emails.filter(item => selected.includes(item._id)), [emails, selected]);
  const selectedVerified = selectedEmails.filter(item => item.verification?.status === 'verified');
  const toggleAll = event => setSelected(event.target.checked ? emails.map(item => item._id) : []);
  const toggle = id => setSelected(value => value.includes(id) ? value.filter(item => item !== id) : [...value, id]);

  const copy = async values => {
    if (!values.length) return;
    try {
      await navigator.clipboard.writeText(values.map(item => item.email).join('\n'));
      setNotice(`${values.length} email${values.length === 1 ? '' : 's'} copied.`);
    } catch {
      setError('Clipboard access was denied by your browser.');
    }
  };

  const copyAll = async () => {
    try {
      const path = searchJobId ? `/search/${searchJobId}/emails` : '/emails';
      const params = { page: 1, limit: 500, search: search || undefined, category: activeCategory || undefined,
        emailType: emailType || undefined, verificationStatus: 'verified' };
      const first = await api.get(path, { params });
      const all = first.data.data.emails;
      const pages = first.data.data.pagination.pages;
      for (let page = 2; page <= pages; page += 1) {
        const { data } = await api.get(path, { params: { ...params, page } });
        all.push(...data.data.emails);
      }
      if (!all.length) {
        setNotice('No verified emails match these filters.');
        return;
      }
      await navigator.clipboard.writeText(all.map(item => item.email).join('\n'));
      setNotice(`${all.length} emails copied.`);
    } catch (err) {
      setError(err.name === 'NotAllowedError' ? 'Clipboard access was denied by your browser.' : errorMessage(err));
    }
  };

  const download = async (format, status = 'verified') => {
    try {
      const params = { format, search: search || undefined, category: activeCategory || undefined, emailType: emailType || undefined,
        searchJobId: searchJobId || undefined, verificationStatus: status };
      const response = await api.get('/emails/export', { params, responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `emails.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const verifySelected = async () => {
    setVerifying(true);
    setError('');
    setNotice('');
    try {
      let checked = 0;
      for (let offset = 0; offset < selected.length; offset += verificationBatchSize) {
        const ids = selected.slice(offset, offset + verificationBatchSize);
        const { data } = await api.post('/emails/verify', { ids }, { timeout: 120000 });
        checked += data.data.checked;
      }
      await refresh();
      setNotice(`Verification results updated for ${checked} email${checked === 1 ? '' : 's'}.`);
    } catch (err) {
      await refresh();
      setError(errorMessage(err));
    } finally {
      setVerifying(false);
    }
  };

  const deleteSelected = async () => {
    if (!selected.length || !window.confirm(`Delete ${selected.length} selected email record(s)?`)) return;
    try {
      const results = await Promise.allSettled(selected.map(id => api.delete(`/emails/${id}`)));
      const deleted = results.filter(result => result.status === 'fulfilled').length;
      await refresh();
      if (!searchJobId) await refreshCategories();
      const failed = results.length - deleted;
      if (failed) setError(`Deleted ${deleted}; ${failed} record(s) could not be deleted.`);
      else setNotice(`${deleted} email record(s) deleted.`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Stack spacing={2.5}>
      <Box className="page-heading">
        <Box><Typography variant="h4">Email Results</Typography><Typography color="text.secondary" sx={{ mt: 0.6 }}>{searchJobId ? 'Emails discovered by this search' : 'Saved business contacts'}</Typography></Box>
        <Stack direction="row" spacing={1} flexWrap="wrap">
          <Button onClick={copyAll} startIcon={<ContentCopyRoundedIcon />} variant="outlined">Copy verified</Button>
          {(searchJobId || activeCategory) && <Button onClick={() => download('csv', verificationStatus || null)} startIcon={<DownloadRoundedIcon />} variant="outlined">Export found CSV</Button>}
          <Button onClick={() => download('csv')} startIcon={<DownloadRoundedIcon />} variant="contained">Export verified CSV</Button>
          <Button onClick={() => download('txt')} variant="outlined">Export verified TXT</Button>
        </Stack>
      </Box>
      {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
      <Card className="panel-card"><CardContent>
        <Box className="result-toolbar">
          <TextField size="small" value={search} onChange={event => { setSearch(event.target.value); setPagination(value => ({ ...value, page: 1 })); }} placeholder="Filter email addresses" />
          {!searchJobId && <FormControl size="small" sx={{ minWidth: 180 }}>
            <InputLabel id="email-category-label">Category</InputLabel>
            <Select labelId="email-category-label" label="Category" value={category}
              onChange={event => { setCategory(event.target.value); setPagination(value => ({ ...value, page: 1 })); }}>
              <MenuItem value="">All categories</MenuItem>
              {category && !categories.includes(category) && <MenuItem value={category}>{category}</MenuItem>}
              {categories.map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
            </Select>
          </FormControl>}
          <FormControl size="small" sx={{ minWidth: 190 }}><InputLabel>Email type</InputLabel><Select label="Email type" value={emailType} onChange={event => { setEmailType(event.target.value); setPagination(value => ({ ...value, page: 1 })); }}><MenuItem value="">All email types</MenuItem><MenuItem value="gmail">Gmail only</MenuItem><MenuItem value="business">Business domain only</MenuItem></Select></FormControl>
          <FormControl size="small" sx={{ minWidth: 170 }}><InputLabel>Verification</InputLabel>
            <Select label="Verification" value={verificationStatus} onChange={event => { setVerificationStatus(event.target.value); setPagination(value => ({ ...value, page: 1 })); }}>
              <MenuItem value="">All statuses</MenuItem>
              {Object.entries(verificationLabels).map(([status, [label]]) => <MenuItem key={status} value={status}>{label}</MenuItem>)}
            </Select>
          </FormControl>
          <Typography variant="body2" color="text.secondary" sx={{ ml: 'auto' }}>{pagination.total.toLocaleString()} unique emails</Typography>
        </Box>
        <Box className="selection-actions">
          <Typography variant="body2" color="text.secondary">{selected.length} selected</Typography>
          <Button size="small" disabled={!selectedVerified.length} onClick={() => copy(selectedVerified)} startIcon={<ContentCopyRoundedIcon />}>Copy selected verified</Button>
          <Button size="small" disabled={!selected.length || verifying} onClick={verifySelected}>{verifying ? 'Verifying…' : 'Verify selected'}</Button>
          <Button size="small" color="error" disabled={!selected.length || verifying} onClick={deleteSelected} startIcon={<DeleteOutlineRoundedIcon />}>Delete selected</Button>
        </Box>
        {loading ? <Box className="center-state"><CircularProgress /></Box> : emails.length ? <TableContainer>
          <Table className="email-table">
            <TableHead><TableRow><TableCell padding="checkbox"><Checkbox checked={allOnPageSelected} indeterminate={selected.length > 0 && !allOnPageSelected} onChange={toggleAll} /></TableCell><TableCell>Email address</TableCell><TableCell>Verification</TableCell><TableCell>Source</TableCell></TableRow></TableHead>
            {categoryGroups.map(group => <TableBody key={group.key}>
              <TableRow className="email-category-row"><TableCell component="th" scope="rowgroup" colSpan={4}>{group.name}</TableCell></TableRow>
              {group.items.map(item => {
                const verification = item.verification;
                const searchLocation = [...new Set([item.searchLocation?.city, item.searchLocation?.state, item.searchLocation?.country].filter(Boolean))].join(', ');
                const [label, color] = verificationLabels[verification?.status] || verificationLabels.unverified;
                return <TableRow hover key={item._id} onClick={() => toggle(item._id)} className="email-row">
                  <TableCell padding="checkbox"><Checkbox checked={selected.includes(item._id)} onClick={event => event.stopPropagation()} /></TableCell>
                  <TableCell><a className="email-link" href={`mailto:${item.email}`} onClick={event => event.stopPropagation()}>{item.email}</a></TableCell>
                  <TableCell><Chip size="small" label={label} color={color} />
                    {verification?.domainValidated && <Typography variant="caption" color="text.secondary" display="block">Mail routing found</Typography>}
                    {verification && <Typography variant="caption" color="text.secondary" display="block">
                      {new Date(verification.checkedAt).toLocaleString()}{verification.detail ? ` · ${verification.detail.replaceAll('_', ' ')}` : ''}
                    </Typography>}
                  </TableCell>
                  <TableCell>{item.sourceUrl ? <a className="email-link" href={item.sourceUrl} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>View source</a> : '—'}
                    {searchLocation && <Typography variant="caption" color="text.secondary" display="block">Searched in {searchLocation}</Typography>}
                    {item.discoveredAt && <Typography variant="caption" color="text.secondary" display="block">
                      Found {new Date(item.discoveredAt).toLocaleDateString()}
                    </Typography>}
                  </TableCell>
                </TableRow>;
              })}
            </TableBody>)}
          </Table>
        </TableContainer> : <Box className="empty-state"><Typography>{search || activeCategory || emailType || verificationStatus ? 'No emails match your filters.' : 'No emails discovered yet.'}</Typography></Box>}
        {pagination.pages > 1 && <Box className="pagination-row"><Button disabled={pagination.page <= 1} onClick={() => setPagination(value => ({ ...value, page: value.page - 1 }))}>Previous</Button><Typography variant="body2">Page {pagination.page} of {pagination.pages}</Typography><Button disabled={pagination.page >= pagination.pages} onClick={() => setPagination(value => ({ ...value, page: value.page + 1 }))}>Next</Button></Box>}
      </CardContent></Card>
      <Typography variant="caption" color="text.secondary">Verification shows the receiving server’s response at the time of the check.</Typography>
    </Stack>
  );
}
