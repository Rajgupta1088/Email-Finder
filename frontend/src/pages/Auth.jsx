import { createContext, useContext, useEffect, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, InputAdornment, Stack, TextField, Typography } from '@mui/material';
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';
import BoltRoundedIcon from '@mui/icons-material/BoltRounded';
import GitHubIcon from '@mui/icons-material/GitHub';
import LockRoundedIcon from '@mui/icons-material/LockRounded';
import MailRoundedIcon from '@mui/icons-material/MailRounded';
import PieChartRoundedIcon from '@mui/icons-material/PieChartRounded';
import TrendingUpRoundedIcon from '@mui/icons-material/TrendingUpRounded';
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded';
import VisibilityOffRoundedIcon from '@mui/icons-material/VisibilityOffRounded';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, errorMessage } from '../api.js';
import './login.css';

const Auth = createContext(null);
export const useAuth = () => useContext(Auth);

function PasswordField({ label, ...props }) {
  const [visible, setVisible] = useState(false);
  return <TextField {...props} label={label} type={visible ? 'text' : 'password'}
    InputProps={{ endAdornment: <InputAdornment position="end">
      <IconButton type="button" edge="end" aria-label={(visible ? 'Hide ' : 'Show ') + label.toLowerCase()}
        onMouseDown={event => event.preventDefault()} onClick={() => setVisible(value => !value)}>
        {visible ? <VisibilityOffRoundedIcon /> : <VisibilityRoundedIcon />}
      </IconButton>
    </InputAdornment> }} />;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const expired = () => setUser(null);
    window.addEventListener('finder-session-expired', expired);
    api.get('/auth/me', { signal: controller.signal }).then(({ data }) => setUser(data.data))
      .catch(() => { if (!controller.signal.aborted) setUser(null); });
    return () => {
      controller.abort();
      window.removeEventListener('finder-session-expired', expired);
    };
  }, []);
  return <Auth.Provider value={{ user, setUser }}>{children}</Auth.Provider>;
}

export function SignInRequired() {
  const { user } = useAuth();
  const location = useLocation();
  if (user === undefined) return <Box className="center-state"><CircularProgress /></Box>;
  return user ? <Outlet /> : <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
}

export function Login() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [help, setHelp] = useState('');
  if (user) return <Navigate to="/" replace />;
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const form = new FormData(event.currentTarget);
      const { data } = await api.post('/auth/login', {
        email: form.get('email'), password: form.get('password'), rememberMe: form.has('rememberMe')
      });
      setUser(data.data);
      navigate(location.state?.from || '/', { replace: true });
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  return <main className="login-page">
    <div className="login-orbit" aria-hidden="true" />
    <div className="login-dots" aria-hidden="true" />
    <div className="login-art-bottom" aria-hidden="true" />
    <div className="login-layout">
      <section className="login-story" aria-label="About Email Marketing CMS">
        <div className="login-art-top" aria-hidden="true" />
        <p className="login-product-name">Email Marketing CMS</p>
        <p className="login-headline"><span>Grow Your Business</span>{' '}<span>with Smart Email Tools</span></p>
        <p className="login-description">Discover business emails, verify contacts, and organize your results with automated search.</p>
        <ul className="login-features">
          <li><TrendingUpRoundedIcon aria-hidden="true" /><span>Business Email<br />Discovery</span></li>
          <li><PieChartRoundedIcon aria-hidden="true" /><span>Verification<br />Results</span></li>
          <li><BoltRoundedIcon aria-hidden="true" /><span>Easy<br />Automation</span></li>
        </ul>
      </section>
      <section className="login-card" aria-labelledby="login-heading">
        <div className="login-mark" aria-hidden="true" />
        <h1 id="login-heading">Sign in</h1>
        <p className="login-subtitle">Email Marketing CMS</p>
        <form className="login-form" onSubmit={submit}>
          {error && <Alert severity="error">{error}</Alert>}
          <div className="login-field">
            <label htmlFor="login-email"><MailRoundedIcon aria-hidden="true" /> Email address *</label>
            <input id="login-email" name="email" type="email" autoComplete="username" placeholder="admin@emailmarketing.test"
              required autoFocus maxLength={254} />
          </div>
          <div className="login-field">
            <label htmlFor="login-password"><LockRoundedIcon aria-hidden="true" /> Password *</label>
            <div className="login-password">
              <input id="login-password" name="password" type={showPassword ? 'text' : 'password'}
                autoComplete="current-password" placeholder="Enter your password" required maxLength={128} />
              <IconButton type="button" aria-label={showPassword ? 'Hide password' : 'Show password'}
                onMouseDown={event => event.preventDefault()} onClick={() => setShowPassword(value => !value)}>
                {showPassword ? <VisibilityOffRoundedIcon /> : <VisibilityRoundedIcon />}
              </IconButton>
            </div>
          </div>
          <div className="login-options">
            <label><input type="checkbox" name="rememberMe" defaultChecked /> Remember me</label>
            <button type="button" className="login-link" onClick={() => setHelp('password')}>Forgot password?</button>
          </div>
          <button type="submit" className="login-submit" disabled={busy}>
            <ArrowForwardRoundedIcon aria-hidden="true" /> {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <div className="login-divider">or continue with</div>
        <div className="login-social" aria-label="Social sign-in">
          <button type="button" disabled aria-label="Google sign-in unavailable" title="Google sign-in is unavailable"><span className="login-google" aria-hidden="true" /></button>
          <button type="button" disabled aria-label="GitHub sign-in unavailable" title="GitHub sign-in is unavailable"><GitHubIcon /></button>
          <button type="button" disabled aria-label="Microsoft sign-in unavailable" title="Microsoft sign-in is unavailable"><span className="login-microsoft" aria-hidden="true"><i /><i /><i /><i /></span></button>
        </div>
        <p className="login-support">Don’t have an account? <button type="button" className="login-link" onClick={() => setHelp('account')}>Contact Support</button></p>
      </section>
    </div>
    <Dialog open={Boolean(help)} onClose={() => setHelp('')} aria-labelledby="login-help-title">
      <DialogTitle id="login-help-title">{help === 'password' ? 'Password help' : 'Account access'}</DialogTitle>
      <DialogContent><DialogContentText>{help === 'password'
        ? 'Contact your Super Admin for help accessing your account.'
        : 'Ask your Super Admin to create an account using your email address.'}</DialogContentText></DialogContent>
      <DialogActions><Button onClick={() => setHelp('')}>Close</Button></DialogActions>
    </Dialog>
  </main>;
}

export function Users() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [formVersion, setFormVersion] = useState(0);
  useEffect(() => {
    if (user?.role !== 'superadmin') return;
    api.get('/auth/users').then(({ data }) => setAccounts(data.data)).catch(err => setError(errorMessage(err)));
  }, [user]);
  if (user?.role !== 'superadmin') return <Navigate to="/" replace />;
  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const { email, password, confirmation } = Object.fromEntries(new FormData(form));
    setNotice('');
    setError('');
    if (password !== confirmation) return setError('Passwords must match.');
    setBusy(true);
    try {
      const { data } = await api.post('/auth/users', { email, password });
      setAccounts(items => [...items, data.data]);
      setNotice('Account created for ' + data.data.email + '.');
      setFormVersion(version => version + 1);
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  async function assignEmail(event, id) {
    event.preventDefault();
    const email = new FormData(event.currentTarget).get('email');
    setNotice('');
    setError('');
    setBusy(true);
    try {
      const { data } = await api.patch('/auth/users/email', { id, email });
      setAccounts(items => items.map(account => account.id === id ? data.data : account));
      setNotice('Login email saved for ' + data.data.email + '.');
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  return <Stack spacing={3} maxWidth={720}>
    <Typography variant="h4">User Management</Typography>
    {error && <Alert severity="error">{error}</Alert>}
    {notice && <Alert severity="success">{notice}</Alert>}
    <Card><CardContent><Stack key={formVersion} component="form" spacing={2} onSubmit={submit}>
      <Typography variant="h6">Add user</Typography>
      <TextField name="email" type="email" label="Email address" required inputProps={{ maxLength: 254 }} />
      <PasswordField name="password" label="Password" autoComplete="new-password" required helperText="At least 12 characters" inputProps={{ minLength: 12, maxLength: 128 }} />
      <PasswordField name="confirmation" label="Confirm password" autoComplete="new-password" required inputProps={{ maxLength: 128 }} />
      <Button type="submit" variant="contained" sx={{ alignSelf: 'flex-start' }} disabled={busy}>Create user</Button>
    </Stack></CardContent></Card>
    <Card><CardContent><Stack spacing={1.5}>
      <Typography variant="h6">Accounts</Typography>
      {[...accounts].sort((a, b) => (a.email || a.legacyUsername).localeCompare(b.email || b.legacyUsername)).map(account => <Stack key={account.id} spacing={1}>
        <Stack direction="row" spacing={1} justifyContent="space-between">
          <Typography sx={{ overflowWrap: 'anywhere' }}>{account.email || account.legacyUsername}</Typography>
          <Chip size="small" label={account.role === 'superadmin' ? 'Super Admin' : 'User'} />
        </Stack>
        {!account.email && <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={1} onSubmit={event => assignEmail(event, account.id)}>
          <TextField name="email" type="email" size="small" label="Login email" required inputProps={{ maxLength: 254 }} />
          <Button type="submit" variant="outlined" disabled={busy}>Set login email</Button>
        </Stack>}
      </Stack>)}
    </Stack></CardContent></Card>
  </Stack>;
}
