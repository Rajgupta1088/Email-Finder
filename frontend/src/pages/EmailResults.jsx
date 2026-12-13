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
import OwnerFilter from '../components/OwnerFilter.jsx';
import { useAuth } from './Auth.jsx';

const verificationLabels = {
  verified: ['Verified', 'success'], invalid: ['Invalid', 'error'], catch_all: ['Catch-all', 'warning'],
  risky: ['Risky', 'warning'], unknown: ['Unknown', 'default'], unverified: ['Unverified', 'default']
};
const emailPageSizes = [10, 25, 100, 200, 500, 1000];
const deletionBatchSize = 25;

export default function EmailResults() {
  const { user } = useAuth();
  const isAdmin = user.role === 'superadmin';
  const { jobId } = useParams();
  const [searchParams] = useSearchParams();
  const searchJobId = jobId || searchParams.get('jobId') || '';
  const [emails, setEmails] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState('');
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('');
  const [owner, setOwner] = useState('');
  const [emailType, setEmailType] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [verificationBatchSize, setVerificationBatchSize] = useState(8);
  const [verifying, setVerifying] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const activeCategory = searchJobId ? '' : category;
  const ownerId = isAdmin && !searchJobId ? owner || undefined : undefined;
  const processing = verifying || deleting;

  const refresh = useCallback(async signal => {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get('/emails', { signal, params: {
        page: pagination.page, limit: pageSize, search: search || undefined, searchJobId: searchJobId || undefined,
        category: activeCategory || undefined, ownerId, emailType: emailType || undefined, verificationStatus: verificationStatus || undefined
      } });
      if (signal?.aborted) return;
      setEmails(data.data.emails);
      const { page, pages, total } = data.data.pagination;
      setPagination({ page: Math.min(page, Math.max(1, pages)), pages, total });
      setSelected([]);
    } catch (err) {
      if (!signal?.aborted) setError(errorMessage(err));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [activeCategory, emailType, ownerId, pageSize, pagination.page, search, searchJobId, verificationStatus]);

  const refreshCategories = useCallback(async signal => {
    const { data } = await api.get('/emails/categories', { signal, params: { ownerId } });
    if (!signal?.aborted) setCategories(data.data.categories);
  }, [ownerId]);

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

  const categoryNames = useMemo(() => new Map(categories.map(name => [name.toLowerCase(), name])), [categories]);

  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const allOnPageSelected = emails.length > 0 && emails.every(item => selectedIds.has(item._id));
  const selectedEmails = useMemo(() => emails.filter(item => selectedIds.has(item._id)), [emails, selectedIds]);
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
        emailType: emailType || undefined, ownerId, verificationStatus: 'verified' };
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
      const addresses = [...new Set(all.map(item => item.email))];
      await navigator.clipboard.writeText(addresses.join('\n'));
      setNotice(`${addresses.length} emails copied.`);
    } catch (err) {
      setError(err.name === 'NotAllowedError' ? 'Clipboard access was denied by your browser.' : errorMessage(err));
    }
  };

  const download = async (format, status = 'verified') => {
    try {
      const params = { format, search: search || undefined, category: activeCategory || undefined, emailType: emailType || undefined,
        searchJobId: searchJobId || undefined, ownerId, verificationStatus: status };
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
    if (processing || !selected.length || !window.confirm(`Delete ${selected.length} selected email record(s)?`)) return;
    setDeleting(true);
    try {
      let deleted = 0;
      for (let offset = 0; offset < selected.length; offset += deletionBatchSize) {
        const ids = selected.slice(offset, offset + deletionBatchSize);
        const results = await Promise.allSettled(ids.map(id => api.delete(`/emails/${id}`)));
        deleted += results.filter(result => result.status === 'fulfilled').length;
      }
      await refresh();
      if (!searchJobId) await refreshCategories();
      const failed = selected.length - deleted;
      if (failed) setError(`Deleted ${deleted}; ${failed} record(s) could not be deleted.`);
      else setNotice(`${deleted} email record(s) deleted.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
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
          <TextField size="small" value={search} disabled={processing} onChange={event => { setSearch(event.target.value); setPagination(value => ({ ...value, page: 1 })); }} placeholder="Filter email addresses" />
          {isAdmin && !searchJobId && <OwnerFilter value={owner} disabled={processing} onChange={value => {
            setOwner(value);
            setCategory('');
            setSelected([]);
            setPagination(current => ({ ...current, page: 1 }));
          }} />}
          {!searchJobId && <FormControl size="small" sx={{ minWidth: 180 }} disabled={processing}>
            <InputLabel id="email-category-label">Category</InputLabel>
            <Select labelId="email-category-label" label="Category" value={category}
              onChange={event => { setCategory(event.target.value); setPagination(value => ({ ...value, page: 1 })); }}>
              <MenuItem value="">All categories</MenuItem>
              {category && !categories.includes(category) && <MenuItem value={category}>{category}</MenuItem>}
              {categories.map(name => <MenuItem key={name} value={name}>{name}</MenuItem>)}
            </Select>
          </FormControl>}
          <FormControl size="small" sx={{ minWidth: 190 }} disabled={processing}><InputLabel>Email type</InputLabel><Select label="Email type" value={emailType} onChange={event => { setEmailType(event.target.value); setPagination(value => ({ ...value, page: 1 })); }}><MenuItem value="">All email types</MenuItem><MenuItem value="gmail">Gmail only</MenuItem><MenuItem value="business">Business domain only</MenuItem></Select></FormControl>
          <FormControl size="small" sx={{ minWidth: 170 }} disabled={processing}><InputLabel>Verification</InputLabel>
            <Select label="Verification" value={verificationStatus} onChange={event => { setVerificationStatus(event.target.value); setPagination(value => ({ ...value, page: 1 })); }}>
              <MenuItem value="">All statuses</MenuItem>
              {Object.entries(verificationLabels).map(([status, [label]]) => <MenuItem key={status} value={status}>{label}</MenuItem>)}
            </Select>
          </FormControl>
          <Typography variant="body2" color="text.secondary" sx={{ ml: 'auto' }}>{pagination.total.toLocaleString()} {isAdmin && !ownerId && !searchJobId ? 'email records' : 'unique emails'}</Typography>
        </Box>
        <Box className="selection-actions">
          <Typography variant="body2" color="text.secondary">{selected.length} selected</Typography>
          <Button size="small" disabled={!selectedVerified.length} onClick={() => copy(selectedVerified)} startIcon={<ContentCopyRoundedIcon />}>Copy selected verified</Button>
          <Button size="small" disabled={!selected.length || loading || processing} onClick={verifySelected}>{verifying ? 'Verifying…' : 'Verify selected'}</Button>
          <Button size="small" color="error" disabled={!selected.length || loading || processing} onClick={deleteSelected}
            startIcon={<DeleteOutlineRoundedIcon />}>{deleting ? 'Deleting…' : 'Delete selected'}</Button>
        </Box>
        {loading ? <Box className="center-state"><CircularProgress /></Box> : emails.length ? <TableContainer>
          <Table className="email-table">
            <TableHead><TableRow><TableCell padding="checkbox"><Checkbox checked={allOnPageSelected} indeterminate={selected.length > 0 && !allOnPageSelected} onChange={toggleAll} /></TableCell><TableCell>Email address</TableCell>{isAdmin && <TableCell>User</TableCell>}<TableCell>Category</TableCell><TableCell>Verification</TableCell><TableCell>Source</TableCell></TableRow></TableHead>
            <TableBody>
              {emails.map(item => {
                const labels = item.categories?.length ? item.categories : [item.category || 'Uncategorized'];
                const categoryLabel = labels.map(label => categoryNames.get(label.toLowerCase()) || label).join(', ');
                const verification = item.verification;
                const searchLocation = [...new Set([item.searchLocation?.city, item.searchLocation?.state, item.searchLocation?.country].filter(Boolean))].join(', ');
                const [label, color] = verificationLabels[verification?.status] || verificationLabels.unverified;
                return <TableRow hover key={item._id} onClick={() => toggle(item._id)} className="email-row">
                  <TableCell padding="checkbox"><Checkbox checked={selectedIds.has(item._id)} onClick={event => event.stopPropagation()} /></TableCell>
                  <TableCell><a className="email-link" href={`mailto:${item.email}`} onClick={event => event.stopPropagation()}>{item.email}</a></TableCell>
                  {isAdmin && <TableCell>{item.ownerName || user.email}</TableCell>}
                  <TableCell className="email-category-cell">{categoryLabel}</TableCell>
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
            </TableBody>
          </Table>
        </TableContainer> : <Box className="empty-state"><Typography>{search || activeCategory || emailType || verificationStatus ? 'No emails match your filters.' : 'No emails discovered yet.'}</Typography></Box>}
        <Box className="pagination-row">
          <FormControl size="small" sx={{ minWidth: 135 }} disabled={loading || processing}>
            <InputLabel id="email-page-size-label">Rows per page</InputLabel>
            <Select labelId="email-page-size-label" label="Rows per page" value={pageSize} onChange={event => {
              setPageSize(Number(event.target.value));
              setPagination(value => ({ ...value, page: 1 }));
              setSelected([]);
            }}>
              {emailPageSizes.map(size => <MenuItem key={size} value={size}>{size}</MenuItem>)}
            </Select>
          </FormControl>
          {pagination.total > 0 && <Stack direction="row" spacing={1} alignItems="center">
            <Button disabled={loading || processing || pagination.page <= 1}
              onClick={() => setPagination(value => ({ ...value, page: value.page - 1 }))}>Previous</Button>
            <Typography variant="body2" whiteSpace="nowrap" aria-live="polite">Page {pagination.page} of {pagination.pages}</Typography>
            <Button disabled={loading || processing || pagination.page >= pagination.pages}
              onClick={() => setPagination(value => ({ ...value, page: value.page + 1 }))}>Next</Button>
          </Stack>}
        </Box>
      </CardContent></Card>
      <Typography variant="caption" color="text.secondary">Verification shows the receiving server’s response at the time of the check.</Typography>
    </Stack>
  );
}
