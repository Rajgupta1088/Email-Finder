import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert, Box, Button, Card, CardContent, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Pagination, Select,
  Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography
} from '@mui/material';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import { api, errorMessage } from '../api.js';
import OwnerFilter from '../components/OwnerFilter.jsx';
import { useAuth } from './Auth.jsx';

export default function History() {
  const { user } = useAuth();
  const isAdmin = user.role === 'superadmin';
  const [jobs, setJobs] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pages: 1 });
  const [status, setStatus] = useState('');
  const [owner, setOwner] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [deleteRequest, setDeleteRequest] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const [continuing, setContinuing] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api.get('/search', { signal: controller.signal, params: { page: pagination.page, limit: 15, status: status || undefined,
      ownerId: isAdmin ? owner || undefined : undefined } })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setJobs(data.data.jobs);
        const next = data.data.pagination;
        setPagination({ ...next, page: Math.min(next.page, Math.max(1, next.pages)) });
      })
      .catch(err => { if (!controller.signal.aborted) setError(errorMessage(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [pagination.page, revision, status, isAdmin, owner]);

  const selectedOnPage = jobs.filter(job => selected.has(job._id)).length;
  const allOnPageSelected = jobs.length > 0 && selectedOnPage === jobs.length;
  const deleteCount = deleteRequest?.ids.length || 0;
  const deleteTitle = deleteCount === 1 ? 'Delete search' : `Delete ${deleteCount} searches`;

  const changeSelection = (ids, checked) => setSelected(current => {
    const next = new Set(current);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    return next;
  });

  const confirmDelete = (ids, job) => {
    setDeleteError('');
    setNotice('');
    setDeleteRequest({ ids, job });
  };

  const continueSearch = async job => {
    setContinuing(job._id);
    setError('');
    setNotice('');
    try {
      await api.post(`/search/${job._id}/continue`);
      setRevision(value => value + 1);
      setNotice('Search queued to continue with its saved emails.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setContinuing(null);
    }
  };

  const deleteSearches = async () => {
    setDeleting(true);
    setDeleteError('');
    setNotice('');
    try {
      const removed = new Set();
      const failed = [];
      const { ids, job } = deleteRequest;
      const batchSize = 5;
      for (let offset = 0; offset < ids.length; offset += batchSize) {
        const batch = ids.slice(offset, offset + batchSize);
        const attempts = await Promise.allSettled(batch.map(id => api.delete(`/search/${id}`)));
        attempts.forEach((attempt, index) => {
          const id = batch[index];
          if (attempt.status === 'fulfilled' || attempt.reason?.response?.status === 404) removed.add(id);
          else failed.push({ id, error: attempt.reason });
        });
      }

      if (removed.size) {
        setJobs(current => current.filter(entry => !removed.has(entry._id)));
        changeSelection(removed, false);
        setRevision(value => value + 1);
      }

      const removedText = `${removed.size} ${removed.size === 1 ? 'search' : 'searches'} removed from history.`;
      if (failed.length) {
        const messages = [...new Set(failed.map(item => errorMessage(item.error)))].join(' ');
        setDeleteError(removed.size ? `${removedText} ${messages}` : messages);
        setDeleteRequest({ ids: failed.map(item => item.id), job });
      } else {
        setDeleteRequest(null);
        setNotice(removedText);
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Stack spacing={2.5}>
      <Box className="page-heading"><Box><Typography variant="h4">Search History</Typography><Typography color="text.secondary" sx={{ mt: 0.6 }}>Review your discovery jobs and their results.</Typography></Box>
        <Stack direction={{ xs: 'column', sm: 'row' }} gap={1}>
        {isAdmin && <OwnerFilter value={owner} onChange={value => { setOwner(value); setSelected(new Set()); setPagination(current => ({ ...current, page: 1 })); }} />}
        <Select size="small" displayEmpty value={status} onChange={event => { setSelected(new Set()); setStatus(event.target.value); setPagination(value => ({ ...value, page: 1 })); }} sx={{ minWidth: 150 }}>
          <MenuItem value="">All statuses</MenuItem>{['queued', 'searching', 'discovering', 'extracting', 'completed', 'partial', 'failed'].map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}
        </Select>
        </Stack>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
      <Card className="panel-card"><CardContent sx={{ p: 0 }}>
        <Box className="selection-actions" sx={{ px: 2, borderTop: 0 }}>
          <Typography variant="body2" color="text.secondary">{selected.size} selected</Typography>
          <Button size="small" color="error" startIcon={<DeleteOutlineRoundedIcon />} disabled={!selected.size || deleting}
            onClick={() => confirmDelete([...selected])}>Delete selected</Button>
          {selected.size > 0 && <Button size="small" onClick={() => setSelected(new Set())}>Clear selection</Button>}
        </Box>
        {loading ? <Box className="center-state"><CircularProgress /></Box> : jobs.length ? <TableContainer>
          <Table>
            <TableHead><TableRow>
              <TableCell padding="checkbox"><Checkbox checked={allOnPageSelected} indeterminate={selectedOnPage > 0 && !allOnPageSelected}
                inputProps={{ 'aria-label': 'Select all searches on this page' }}
                onChange={event => changeSelection(jobs.map(job => job._id), event.target.checked)} /></TableCell>
              <TableCell>Search</TableCell>{isAdmin && <TableCell>User</TableCell>}<TableCell>Location</TableCell><TableCell>Target</TableCell><TableCell>Emails found</TableCell><TableCell>Status</TableCell><TableCell>Started</TableCell><TableCell />
            </TableRow></TableHead>
            <TableBody>{jobs.map(job => <TableRow hover selected={selected.has(job._id)} key={job._id}>
              <TableCell padding="checkbox"><Checkbox checked={selected.has(job._id)} inputProps={{ 'aria-label': `Select ${job.category} search` }}
                onChange={event => changeSelection([job._id], event.target.checked)} /></TableCell>
              <TableCell>
                <Typography fontWeight={650}>{job.category}</Typography>
                {job.mode === 'formula' && <Typography display="block" variant="caption" color="text.secondary" sx={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{job.query}</Typography>}
              </TableCell>
              {isAdmin && <TableCell>{job.ownerName || user.email}</TableCell>}
              <TableCell>{[...new Set([job.city, job.state, job.country].filter(Boolean))].join(', ')}</TableCell>
              <TableCell>{job.targetEmails}</TableCell>
              <TableCell>{job.verificationRequired ? `${job.verifiedEmailsFound || 0} verified · ${job.uniqueEmailsFound || 0} saved` : job.uniqueEmailsFound || 0}</TableCell>
              <TableCell><span className={`status-pill status-${job.status}`}>{job.status}</span></TableCell>
              <TableCell>{job.startedAt ? new Date(job.startedAt).toLocaleString() : '—'}</TableCell>
              <TableCell>
                <Stack direction="row" spacing={1}>
                  <Button component={Link} to={`/history/${job._id}`} size="small" endIcon={<OpenInNewRoundedIcon />}>Results</Button>
                  {job.canResume && <Button size="small" disabled={Boolean(continuing)} onClick={() => continueSearch(job)}>Resume</Button>}
                  <Button size="small" color="error" startIcon={<DeleteOutlineRoundedIcon />} onClick={() => confirmDelete([job._id], job)}>Delete</Button>
                </Stack>
              </TableCell>
            </TableRow>)}</TableBody>
          </Table>
        </TableContainer> : <Box className="empty-state"><Typography>No search jobs match this filter.</Typography></Box>}
      </CardContent></Card>
      {pagination.pages > 1 && <Pagination count={pagination.pages} page={pagination.page} onChange={(_, page) => setPagination(value => ({ ...value, page }))} />}
      <Dialog open={Boolean(deleteRequest)} onClose={deleting ? undefined : () => setDeleteRequest(null)} aria-labelledby="delete-search-title" fullWidth maxWidth="xs">
        <DialogTitle id="delete-search-title">{deleteTitle} from history?</DialogTitle>
        <DialogContent>
          {deleteRequest?.job && <Typography>{[deleteRequest.job.category, deleteRequest.job.city, deleteRequest.job.state, deleteRequest.job.country].filter(Boolean).join(' · ')}</Typography>}
          <Typography color="text.secondary" sx={{ mt: 1 }}>Saved addresses are available in Email Results.</Typography>
          {deleteError && <Alert severity="error" sx={{ mt: 2 }}>{deleteError}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button disabled={deleting} onClick={() => setDeleteRequest(null)}>Cancel</Button>
          <Button color="error" variant="contained" disabled={deleting} onClick={deleteSearches}>{deleting ? 'Deleting…' : deleteTitle}</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
