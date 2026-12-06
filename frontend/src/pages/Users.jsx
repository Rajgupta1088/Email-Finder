import { useEffect, useRef, useState } from 'react';
import {
  Alert, Avatar, Button, Card, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogContentText, DialogTitle, IconButton, InputAdornment, MenuItem, Stack, Table, TableBody,
  TableCell, TableContainer, TableHead, TablePagination, TableRow, TableSortLabel, TextField, Typography
} from '@mui/material';
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import GroupOutlinedIcon from '@mui/icons-material/GroupOutlined';
import PersonAddAlt1RoundedIcon from '@mui/icons-material/PersonAddAlt1Rounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import VisibilityOffRoundedIcon from '@mui/icons-material/VisibilityOffRounded';
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded';
import { Navigate } from 'react-router-dom';
import { api, errorMessage } from '../api.js';
import { useAuth } from './Auth.jsx';
import './users.css';

const accountName = account => account.email || account.legacyUsername;

function PasswordField({ label, ...props }) {
  const [visible, setVisible] = useState(false);
  return <TextField {...props} fullWidth required label={label}
    autoComplete="new-password" type={visible ? 'text' : 'password'}
    slotProps={{
      htmlInput: { minLength: 12, maxLength: 128 },
      input: {
        endAdornment: <InputAdornment position="end">
          <IconButton type="button" edge="end" aria-label={(visible ? 'Hide ' : 'Show ') + label.toLowerCase()}
            onMouseDown={event => event.preventDefault()} onClick={() => setVisible(value => !value)}>
            {visible ? <VisibilityOffRoundedIcon /> : <VisibilityRoundedIcon />}
          </IconButton>
        </InputAdornment>
      }
    }} />;
}

function AccountDialog({ account, onClose, onSaved }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const emailInput = useRef(null);
  const title = account ? 'Set login email' : 'Create user';

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const { email, password, confirmation } = Object.fromEntries(new FormData(event.currentTarget));
    if (!account && password !== confirmation) {
      setError('Passwords must match.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const { data } = account
        ? await api.patch('/auth/users/email', { id: account.id, email })
        : await api.post('/auth/users', { email, password });
      onSaved(data.data);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return <Dialog open onClose={() => { if (!busy) onClose(); }} aria-labelledby="account-dialog-title"
    aria-describedby="account-dialog-description" maxWidth="xs" fullWidth
    slotProps={{
      paper: { className: 'users-dialog' },
      transition: { onEntered: container => { if (container === document.activeElement) emailInput.current?.focus(); } }
    }}>
    <form onSubmit={submit} aria-busy={busy}>
      <DialogTitle id="account-dialog-title">
        {title}
        <IconButton type="button" onClick={onClose} disabled={busy} aria-label="Close form"><CloseRoundedIcon /></IconButton>
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <DialogContentText id="account-dialog-description">
            {account ? <>Add an email address for <strong>{accountName(account)}</strong> so they can sign in.</>
              : 'Create an account with email and password access to the CMS.'}
          </DialogContentText>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField name="email" label="Email address" type="email" autoComplete="off" required fullWidth inputRef={emailInput}
            slotProps={{ htmlInput: { maxLength: 254 } }} />
          {!account && <>
            <PasswordField name="password" label="Password" helperText="At least 12 characters" />
            <PasswordField name="confirmation" label="Confirm password" />
          </>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button type="button" color="inherit" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" variant="contained" disableElevation disabled={busy}>{busy ? 'Saving…' : title}</Button>
      </DialogActions>
    </form>
  </Dialog>;
}

function DeleteUsersDialog({ accounts, onClose, onDeleted }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const ids = accounts.map(account => account.id);
      const { data } = await api.delete('/auth/users', { data: { ids } });
      onDeleted(ids, data.data.deleted);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return <Dialog open onClose={() => { if (!busy) onClose(); }} aria-labelledby="delete-users-title"
    aria-describedby="delete-users-description" maxWidth="xs" fullWidth
    slotProps={{ paper: { className: 'users-dialog', role: 'alertdialog' } }}>
    <DialogTitle id="delete-users-title">Delete {accounts.length} {accounts.length === 1 ? 'user' : 'users'}?</DialogTitle>
    <DialogContent>
      <DialogContentText id="delete-users-description">
        Deletion is permanent and immediately removes sign-in access for these accounts.
      </DialogContentText>
      <ul className="users-delete-list">
        {accounts.map(account => <li key={account.id}>{accountName(account)}</li>)}
      </ul>
      {error && <Alert severity="error">{error}</Alert>}
    </DialogContent>
    <DialogActions>
      <Button color="inherit" onClick={onClose} disabled={busy} autoFocus>Cancel</Button>
      <Button variant="contained" color="error" onClick={remove} disableElevation disabled={busy}>
        {busy ? 'Deleting…' : 'Delete selected'}
      </Button>
    </DialogActions>
  </Dialog>;
}

export default function Users() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'superadmin';
  const [accounts, setAccounts] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(null);
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('all');
  const [direction, setDirection] = useState('asc');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [selected, setSelected] = useState(new Set());
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    api.get('/auth/users', { signal: controller.signal })
      .then(({ data }) => setAccounts(data.data))
      .catch(err => { if (!controller.signal.aborted) setLoadError(errorMessage(err)); });
    return () => controller.abort();
  }, [isAdmin, loadAttempt]);

  if (!isAdmin) return <Navigate to="/" replace />;

  const search = query.trim().toLowerCase();
  const filtered = (accounts || []).filter(account =>
    (role === 'all' || account.role === role) && accountName(account).toLowerCase().includes(search));
  filtered.sort((a, b) => accountName(a).localeCompare(accountName(b)) * (direction === 'asc' ? 1 : -1));
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / rowsPerPage) - 1));
  const visibleAccounts = filtered.slice(currentPage * rowsPerPage, (currentPage + 1) * rowsPerPage);
  const deletableAccounts = visibleAccounts.filter(account => account.role === 'user');
  const selectedAccounts = deletableAccounts.filter(account => selected.has(account.id));
  const allSelected = deletableAccounts.length > 0 && selectedAccounts.length === deletableAccounts.length;

  function changePage(value = 0) {
    setPage(value);
    setSelected(new Set());
  }

  function selectAccount(id, checked) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function removeAccounts(ids, deleted) {
    const removed = new Set(ids);
    setAccounts(items => items.filter(item => !removed.has(item.id)));
    const lastPage = Math.max(0, Math.ceil((filtered.length - ids.length) / rowsPerPage) - 1);
    setPage(Math.min(currentPage, lastPage));
    setSelected(new Set());
    setDeleteOpen(false);
    setNotice(deleted ? `${deleted} ${deleted === 1 ? 'user' : 'users'} deleted.` : 'The selected accounts had already been removed.');
  }

  function saveAccount(account) {
    setAccounts(items => [...items.filter(item => item.id !== account.id), account]);
    setNotice(dialog.account ? `Login email saved for ${account.email}.` : `Account created for ${account.email}.`);
    setDialog(null);
  }

  return <section className="users-page" aria-labelledby="users-heading">
    <header className="users-header">
      <div className="users-heading">
        <span className="users-heading-icon"><GroupOutlinedIcon /></span>
        <div>
          <Typography id="users-heading" component="h1" variant="h4">User Management</Typography>
          <Typography className="users-description">Manage who can sign in to Email Marketing CMS.</Typography>
        </div>
      </div>
      <Button className="users-create" variant="contained" disableElevation startIcon={<PersonAddAlt1RoundedIcon />}
        disabled={!accounts} onClick={() => setDialog({ account: null })}>Create user</Button>
    </header>

    {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
    <Card component="section" className="users-card" aria-labelledby="accounts-heading">
      <div className="users-toolbar">
        <div className="users-toolbar-title">
          <Typography id="accounts-heading" component="h2" variant="h6">Accounts</Typography>
          {accounts && <Chip size="small" label={`${accounts.length} total`} className="users-total" />}
        </div>
        {accounts && <div className="users-filters">
          <TextField className="users-search" size="small" type="text" label="Search accounts" value={query}
            onChange={event => { setQuery(event.target.value); changePage(); }}
            slotProps={{ input: {
              startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment>,
              endAdornment: query && <InputAdornment position="end">
                <IconButton size="small" edge="end" aria-label="Clear search"
                  onClick={() => { setQuery(''); changePage(); }}><CloseRoundedIcon fontSize="small" /></IconButton>
              </InputAdornment>
            } }} />
          <TextField className="users-role-filter" select size="small" label="Role" value={role}
            onChange={event => { setRole(event.target.value); changePage(); }}>
            <MenuItem value="all">All roles</MenuItem>
            <MenuItem value="superadmin">Super Admin</MenuItem>
            <MenuItem value="user">User</MenuItem>
          </TextField>
        </div>}
      </div>
      {selectedAccounts.length > 0 && <div className="users-selection">
        <Typography variant="body2" fontWeight={650} role="status">{selectedAccounts.length} selected</Typography>
        <Button size="small" color="error" startIcon={<DeleteOutlineRoundedIcon />} onClick={() => setDeleteOpen(true)}>
          Delete selected
        </Button>
        <Button size="small" color="inherit" onClick={() => setSelected(new Set())}>Clear selection</Button>
      </div>}

      {loadError && <Alert className="users-load-error" severity="error"
        action={<Button color="inherit" size="small" onClick={() => {
          setLoadError('');
          setLoadAttempt(attempt => attempt + 1);
        }}>Retry</Button>}>{loadError}</Alert>}
      {!accounts && !loadError && <div className="users-empty" role="status">
        <CircularProgress size={24} aria-label="Loading accounts" /> Loading accounts…
      </div>}
      {accounts && <>
        <TableContainer>
          <Table className="users-table" aria-labelledby="accounts-heading">
            <TableHead>
              <TableRow>
                <TableCell padding="checkbox" className="users-select-column">
                  <Checkbox size="small" disabled={!deletableAccounts.length} checked={allSelected}
                    indeterminate={selectedAccounts.length > 0 && !allSelected}
                    slotProps={{ input: { 'aria-label': 'Select all users on this page' } }}
                    onChange={event => setSelected(new Set(event.target.checked ? deletableAccounts.map(account => account.id) : []))} />
                </TableCell>
                <TableCell className="users-email-column" sortDirection={direction}>
                  <TableSortLabel active direction={direction}
                    onClick={() => { setDirection(direction === 'asc' ? 'desc' : 'asc'); changePage(); }}>
                    Account
                  </TableSortLabel>
                </TableCell>
                <TableCell className="users-role-column">Role</TableCell>
                <TableCell className="users-sign-in-column">Sign-in method</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {visibleAccounts.map(account => {
                const name = accountName(account);
                const admin = account.role === 'superadmin';
                return <TableRow key={account.id} hover selected={selected.has(account.id)}>
                  <TableCell padding="checkbox" className="users-select-column">
                    <Checkbox size="small" checked={selected.has(account.id)} disabled={account.role !== 'user'}
                      slotProps={{ input: { 'aria-label': `Select ${name}` } }}
                      onChange={event => selectAccount(account.id, event.target.checked)} />
                  </TableCell>
                  <TableCell component="th" scope="row">
                    <div className="users-identity">
                      <Avatar aria-hidden="true" className={admin ? 'users-avatar users-admin-avatar' : 'users-avatar'}>
                        {name.charAt(0).toUpperCase()}
                      </Avatar>
                      <div>
                        <span className="users-account-name">{name}</span>
                        {!account.email && <Button size="small" className="users-assign" onClick={() => setDialog({ account })}>
                          Set login email
                        </Button>}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Chip size="small" className={admin ? 'users-role users-admin-role' : 'users-role'}
                      label={admin ? 'Super Admin' : 'User'} />
                  </TableCell>
                  <TableCell className="users-sign-in-column">
                    {account.email ? <span className="users-sign-in"><CheckCircleOutlineRoundedIcon /> Email &amp; password</span>
                      : <span className="users-email-required">Email required</span>}
                  </TableCell>
                </TableRow>;
              })}
            </TableBody>
          </Table>
        </TableContainer>
        {!filtered.length && <div className="users-empty" role="status">
          {accounts.length ? <SearchRoundedIcon /> : <GroupOutlinedIcon />}
          <Typography component="p" fontWeight={650}>{accounts.length ? 'No matching accounts' : 'No accounts yet'}</Typography>
          {accounts.length > 0 && <Button size="small" onClick={() => { setQuery(''); setRole('all'); changePage(); }}>
            Clear filters
          </Button>}
        </div>}
        <TablePagination component="div" className="users-pagination" count={filtered.length}
          page={currentPage} onPageChange={(_event, value) => changePage(value)}
          rowsPerPage={rowsPerPage} rowsPerPageOptions={[10, 25, 50]} labelRowsPerPage="Rows"
          onRowsPerPageChange={event => { setRowsPerPage(Number(event.target.value)); changePage(); }} />
      </>}
    </Card>

    {dialog && <AccountDialog account={dialog.account} onClose={() => setDialog(null)} onSaved={saveAccount} />}
    {deleteOpen && <DeleteUsersDialog accounts={selectedAccounts} onClose={() => setDeleteOpen(false)} onDeleted={removeAccounts} />}
  </section>;
}
