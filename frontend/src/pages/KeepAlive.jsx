import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
  Alert, Box, Button, Card, CardContent, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControlLabel, MenuItem, Pagination, Snackbar, Stack, Switch, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, TextField, Typography
} from '@mui/material';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';
import { api, searchError } from '../api.js';
import { useAuth } from './Auth.jsx';
import { historyParams, monitoringStatus, targetStatus } from './keepAliveView.js';

const path = '/keepalive';
const intervals = [10, 20, 30, 60];
const emptyTarget = { name: '', url: '', enabled: true, intervalMinutes: null };
const initialFilters = { status: '', from: '', to: '' };
const timestamp = value => value ? new Date(value).toLocaleString() : '—';
const milliseconds = value => value == null ? '—' : `${value.toLocaleString()} ms`;
const dateInput = { slotProps: { inputLabel: { shrink: true } } };
const horizontal = { flexWrap: 'wrap', useFlexGap: true };

function Status({ value: [text, status] }) {
  return <Box component="span" className={`status-pill status-${status}`}>{text}</Box>;
}

function Overview({ data }) {
  const { metrics, targets } = data;
  const cards = [
    ['Monitoring status', <Status value={monitoringStatus(data)} />],
    ['Monitored URLs', targets.length.toLocaleString()],
    ['Successful requests', metrics.successes.toLocaleString()],
    ['Failed requests', metrics.failures.toLocaleString()],
    ['Last successful ping', timestamp(metrics.lastSuccess)],
    ['Average response time', milliseconds(metrics.averageResponseTimeMs)]
  ];
  return <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', lg: 'repeat(3, 1fr)' }, gap: 2 }}>
    {cards.map(([label, value]) => <Card className="metric-card" key={label}><CardContent>
      <Typography variant="body2" color="text.secondary">{label}</Typography>
      <Typography component="div" variant="h6" sx={{ mt: 0.5, fontWeight: 700 }}>{value}</Typography>
    </CardContent></Card>)}
  </Box>;
}

function SyncPanel({ sync, busy, onPublish, onNotice }) {
  const texts = {
    pending: 'GitHub may still use an older configuration. Publish these changes or copy the configuration into the GitHub repository variable.',
    published: 'GitHub accepted the saved configuration. Check the workflow logs or the latest report to confirm execution.',
    observed: 'The latest GitHub report used the saved configuration.'
  };
  async function copy() {
    try {
      await navigator.clipboard.writeText(sync.value);
      onNotice('Configuration copied.');
    } catch {
      onNotice('Clipboard access failed. Select and copy the configuration text.', 'error');
    }
  }
  return <Card className="panel-card"><CardContent>
    <Stack spacing={2}>
      <Typography variant="h6" fontWeight={700}>GitHub Actions synchronization</Typography>
      <Alert severity={sync.state === 'pending' ? 'warning' : 'info'}>{texts[sync.state]}</Alert>
      {!sync.reportingConfigured && <Alert severity="warning">GitHub results require workflow identity on the production service or a matching reporting secret.</Alert>}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} {...horizontal}>
        <Typography variant="body2">Last publish · {timestamp(sync.publishedAt)}</Typography>
        <Typography variant="body2">Last GitHub report · {timestamp(sync.lastReportAt)}</Typography>
      </Stack>
      <Stack direction="row" spacing={1} {...horizontal}>
        {sync.canPublish && <Button variant="outlined" disabled={busy} onClick={onPublish}>Publish to GitHub</Button>}
        <Button onClick={copy}>Copy configuration</Button>
      </Stack>
      <Box component="details">
        <Box component="summary" sx={{ cursor: 'pointer', typography: 'body2' }}>Repository variable {sync.variableName}</Box>
        <TextField fullWidth multiline minRows={2} maxRows={5} value={sync.value} sx={{ mt: 1 }}
          slotProps={{ input: { readOnly: true }, htmlInput: { 'aria-label': 'GitHub repository variable value' } }} />
      </Box>
    </Stack>
  </CardContent></Card>;
}

function Targets({ data, busy, onEdit, onToggle, onTest, onDelete }) {
  return <Card className="panel-card"><CardContent>
    <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1} sx={{ mb: 2 }}>
      <Typography variant="h6" fontWeight={700}>Monitored URLs</Typography>
      <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={() => onEdit(emptyTarget)} disabled={busy}>Add URL</Button>
    </Stack>
    {!data.targets.length ? <Alert severity="info">Add a public HTTPS health endpoint to start monitoring.</Alert> :
      <TableContainer><Table size="small" aria-label="Monitored URLs">
        <TableHead><TableRow>{['Name', 'URL', 'Status', 'Last ping', 'HTTP status', 'Response time', 'Successes', 'Failures', 'Actions']
          .map(label => <TableCell key={label} sx={{ whiteSpace: 'nowrap' }}>{label}</TableCell>)}</TableRow></TableHead>
        <TableBody>{data.targets.map(target => <TableRow key={target.id}>
          <TableCell component="th" scope="row">
            {target.name}
            <Typography variant="caption" display="block" color="text.secondary">Every {target.intervalMinutes ?? data.settings.defaultIntervalMinutes} min</Typography>
          </TableCell>
          <TableCell sx={{ overflowWrap: 'anywhere', minWidth: 160, maxWidth: 260 }}>{target.url}</TableCell>
          <TableCell sx={{ whiteSpace: 'nowrap' }}><Status value={targetStatus(target, data.settings)} /></TableCell>
          <TableCell sx={{ minWidth: 125 }}>{timestamp(target.latest?.timestamp)}</TableCell>
          <TableCell>{target.latest?.httpStatusCode ?? '—'}</TableCell>
          <TableCell sx={{ whiteSpace: 'nowrap' }}>{milliseconds(target.latest?.responseTimeMs)}</TableCell>
          <TableCell>{target.successes}</TableCell>
          <TableCell>{target.failures}</TableCell>
          <TableCell><Stack direction="row" sx={{ minWidth: 245 }} {...horizontal}>
            <Button size="small" disabled={busy} onClick={() => onToggle(target)}>{target.enabled ? 'Disable' : 'Enable'}</Button>
            <Button size="small" disabled={busy} onClick={() => onTest(target)}>Test Now</Button>
            <Button size="small" disabled={busy} onClick={() => onEdit(target)}>Edit</Button>
            <Button size="small" color="error" disabled={busy} onClick={() => onDelete(target)}>Delete</Button>
          </Stack></TableCell>
        </TableRow>)}</TableBody>
      </Table></TableContainer>}
  </CardContent></Card>;
}

function TargetDialog({ target, busy, onClose, onSave }) {
  const [values, setValues] = useState({
    name: target.name, url: target.url, enabled: target.enabled, intervalMinutes: target.intervalMinutes
  });
  const set = (key, value) => setValues(current => ({ ...current, [key]: value }));
  return <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="keepalive-target-title">
    <Box component="form" onSubmit={event => { event.preventDefault(); onSave(values); }}>
      <DialogTitle id="keepalive-target-title">{target.id ? 'Edit monitored URL' : 'Add monitored URL'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField label="Name" autoFocus required value={values.name} onChange={event => set('name', event.target.value)}
            slotProps={{ htmlInput: { maxLength: 80 } }} />
          <TextField label="Health-check URL" type="url" required value={values.url} onChange={event => set('url', event.target.value)}
            helperText="Public HTTPS on port 443. Use a URL without a query string or credentials."
            slotProps={{ htmlInput: { maxLength: 512 } }} />
          <TextField label="Interval" select value={values.intervalMinutes ?? 'default'}
            onChange={event => set('intervalMinutes', event.target.value === 'default' ? null : Number(event.target.value))}>
            <MenuItem value="default">Use default interval</MenuItem>
            {intervals.map(value => <MenuItem key={value} value={value}>{value} minutes</MenuItem>)}
          </TextField>
          <FormControlLabel label="Enabled" control={<Switch checked={values.enabled} onChange={event => set('enabled', event.target.checked)} />} />
        </Stack>
      </DialogContent>
      <DialogActions><Button disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy} type="submit" variant="contained">Save URL</Button></DialogActions>
    </Box>
  </Dialog>;
}

function MonitoringSettings({ settings, busy, onSave }) {
  const { enabled, defaultIntervalMinutes, requestTimeoutMs, retryCount, retryBaseMs } = settings;
  const [values, setValues] = useState({ enabled, defaultIntervalMinutes, requestTimeoutMs, retryCount, retryBaseMs });
  const set = (key, value) => setValues(current => ({ ...current, [key]: value }));
  return <Card className="panel-card"><CardContent>
    <Box component="form" onSubmit={event => {
      event.preventDefault();
      onSave({ ...values, requestTimeoutMs: Number(values.requestTimeoutMs), retryBaseMs: Number(values.retryBaseMs) });
    }}>
      <Stack spacing={2} alignItems="flex-start">
        <Typography variant="h6" fontWeight={700}>Monitoring settings</Typography>
        <FormControlLabel label="Enable scheduled monitoring"
          control={<Switch checked={values.enabled} onChange={event => set('enabled', event.target.checked)} />} />
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ width: '100%' }} {...horizontal}>
          <TextField label="Default interval" select size="small" sx={{ minWidth: 150 }} value={values.defaultIntervalMinutes}
            onChange={event => set('defaultIntervalMinutes', Number(event.target.value))}>
            {intervals.map(value => <MenuItem key={value} value={value}>{value} minutes</MenuItem>)}
          </TextField>
          <TextField label="Request timeout (ms)" type="number" size="small" required value={values.requestTimeoutMs}
            onChange={event => set('requestTimeoutMs', event.target.value)} slotProps={{ htmlInput: { min: 1000, max: 30000 } }} />
          <TextField label="Retry count" select size="small" sx={{ minWidth: 120 }} value={values.retryCount}
            onChange={event => set('retryCount', Number(event.target.value))}>
            {[0, 1, 2].map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}
          </TextField>
          <TextField label="First retry delay (ms)" type="number" size="small" required value={values.retryBaseMs}
            onChange={event => set('retryBaseMs', event.target.value)} slotProps={{ htmlInput: { min: 1000, max: 30000 } }} />
        </Stack>
        <Button type="submit" variant="contained" disabled={busy}>Save settings</Button>
      </Stack>
    </Box>
  </CardContent></Card>;
}

function MonitoringHistory({ refresh, onRefresh }) {
  const [filters, setFilters] = useState(initialFilters);
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState(null);
  const [error, setError] = useState('');
  const badDates = filters.from && filters.to && filters.from > filters.to;
  useEffect(() => {
    if (badDates) return;
    const controller = new AbortController();
    setHistory(null);
    setError('');
    api.get(`${path}/history`, { signal: controller.signal, params: historyParams(filters, page) })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(data.data.total / data.data.limit));
        if (page > lastPage) setPage(lastPage);
        else setHistory(data.data);
      }).catch(err => { if (!controller.signal.aborted) setError(searchError(err)); });
    return () => controller.abort();
  }, [filters, page, refresh, badDates]);
  const filter = (key, value) => { setFilters(current => ({ ...current, [key]: value })); setPage(1); };
  return <Card className="panel-card"><CardContent><Stack spacing={2}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
      <Typography variant="h6" fontWeight={700}>Monitoring history</Typography>
      <Button startIcon={<RefreshRoundedIcon />} onClick={onRefresh}>Refresh</Button>
    </Stack>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} {...horizontal}>
      <TextField label="Status" select size="small" sx={{ minWidth: 130 }} value={filters.status} onChange={event => filter('status', event.target.value)}>
        <MenuItem value="">All statuses</MenuItem><MenuItem value="success">Success</MenuItem><MenuItem value="failure">Failure</MenuItem>
      </TextField>
      <TextField label="From date" type="date" size="small" {...dateInput} value={filters.from} onChange={event => filter('from', event.target.value)} />
      <TextField label="Through date" type="date" size="small" {...dateInput} value={filters.to} onChange={event => filter('to', event.target.value)} />
    </Stack>
    <Typography variant="caption" color="text.secondary">Last 30 days · Times shown in your local timezone</Typography>
    {badDates ? <Alert severity="error">Through date must be on or after the start date.</Alert> :
      error ? <Alert severity="error">{error}</Alert> :
      !history ? <Box className="center-state"><CircularProgress size={24} aria-label="Loading monitoring history" /></Box> :
      !history.items.length ? <Alert severity="info">No checks match these filters.</Alert> :
      <>
        <TableContainer><Table size="small" aria-label="Monitoring history">
          <TableHead><TableRow>{['Date and time', 'Target URL', 'HTTP status', 'Response time', 'Result', 'Source', 'Error']
            .map(label => <TableCell key={label} sx={{ whiteSpace: 'nowrap' }}>{label}</TableCell>)}</TableRow></TableHead>
          <TableBody>{history.items.map(attempt => <TableRow key={attempt._id}>
            <TableCell sx={{ minWidth: 125 }}>{timestamp(attempt.timestamp)}</TableCell>
            <TableCell sx={{ overflowWrap: 'anywhere', minWidth: 165, maxWidth: 300 }}>{attempt.url}</TableCell>
            <TableCell>{attempt.httpStatusCode ?? '—'}</TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>{milliseconds(attempt.responseTimeMs)}</TableCell>
            <TableCell><Status value={attempt.success ? ['Success', 'completed'] : ['Failure', 'failed']} /></TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>{attempt.source === 'github' ? 'GitHub Actions' : 'Test Now'}</TableCell>
            <TableCell sx={{ minWidth: 135 }}>{attempt.errorMessage ?? '—'}</TableCell>
          </TableRow>)}</TableBody>
        </Table></TableContainer>
        <Box className="pagination-row">
          <Typography variant="body2" color="text.secondary">{history.total.toLocaleString()} attempts</Typography>
          <Pagination count={Math.ceil(history.total / history.limit)} page={page}
            onChange={(_event, value) => setPage(value)} siblingCount={0} size="small" aria-label="Monitoring history pages" />
        </Box>
      </>}
  </Stack></CardContent></Card>;
}

function KeepAliveDashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const refreshData = () => setRefresh(value => value + 1);
  const notify = (message, severity = 'success') => setNotice({ message, severity });
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api.get(`${path}/status`, { signal: controller.signal })
      .then(({ data: response }) => { if (!controller.signal.aborted) setData(response.data); })
      .catch(err => { if (!controller.signal.aborted) setError(searchError(err)); });
    return () => controller.abort();
  }, [refresh]);

  async function act(action, onSuccess) {
    setBusy(true);
    try {
      const response = await action();
      onSuccess(response.data?.data);
      refreshData();
    } catch (err) {
      notify(searchError(err), 'error');
    } finally {
      setBusy(false);
    }
  }
  const saveTarget = values => act(() => editing.id ? api.patch(`${path}/targets/${editing.id}`, values) : api.post(`${path}/targets`, values),
    () => { setEditing(null); notify('URL saved. Review GitHub synchronization.'); });
  const toggle = target => act(() => api.patch(`${path}/targets/${target.id}`, { enabled: !target.enabled }),
    () => notify('URL updated. Review GitHub synchronization.'));
  const test = target => act(() => api.post(`${path}/test/${target.id}`, {}, { timeout: 35000 }), result => {
    if (result.success) notify(`Check passed with HTTP ${result.httpStatusCode}.`);
    else notify(result.errorMessage, 'error');
  });
  const remove = () => act(() => api.delete(`${path}/targets/${deleting.id}`),
    () => { setDeleting(null); notify('URL deleted. Review GitHub synchronization.'); });

  return <Stack spacing={3}>
    <Box className="page-heading"><Box>
      <Typography variant="h4">Auto Keep-Alive</Typography>
      <Typography color="text.secondary" sx={{ mt: 0.6 }}>Manage public health checks scheduled by GitHub Actions.</Typography>
    </Box></Box>
    {error && <Alert severity="error" action={<Button color="inherit" onClick={refreshData}>Retry</Button>}>{error}</Alert>}
    {!data && !error && <Box className="center-state"><CircularProgress aria-label="Loading keep-alive dashboard" /></Box>}
    {data && <>
      <Overview data={data} />
      <SyncPanel sync={data.sync} busy={busy} onNotice={notify}
        onPublish={() => act(() => api.post(`${path}/sync`, {}, { timeout: 20000 }), () => notify('Configuration published to GitHub.'))} />
      <Targets data={data} busy={busy} onEdit={setEditing} onToggle={toggle} onTest={test} onDelete={setDeleting} />
      <MonitoringSettings key={data.settings.updatedAt ?? 'initial'} settings={data.settings} busy={busy}
        onSave={values => act(() => api.patch(`${path}/settings`, values), () => notify('Settings saved. Review GitHub synchronization.'))} />
      <MonitoringHistory refresh={refresh} onRefresh={refreshData} />
    </>}
    {editing && <TargetDialog target={editing} busy={busy} onSave={saveTarget} onClose={() => setEditing(null)} />}
    {deleting && <Dialog open onClose={busy ? undefined : () => setDeleting(null)} aria-labelledby="keepalive-delete-title">
      <DialogTitle id="keepalive-delete-title">Delete {deleting.name}?</DialogTitle>
      <DialogContent>Publish the updated configuration to remove this URL from future GitHub checks.</DialogContent>
      <DialogActions><Button disabled={busy} onClick={() => setDeleting(null)}>Cancel</Button>
        <Button disabled={busy} color="error" onClick={remove}>Delete URL</Button></DialogActions>
    </Dialog>}
    <Snackbar open={Boolean(notice)} autoHideDuration={6000} onClose={() => setNotice(null)}>
      {notice ? <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.message}</Alert> : undefined}
    </Snackbar>
  </Stack>;
}

export default function KeepAlive() {
  const { user } = useAuth();
  return user.role === 'superadmin' ? <KeepAliveDashboard /> : <Navigate to="/" replace />;
}
