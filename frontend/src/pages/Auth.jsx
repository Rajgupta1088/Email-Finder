import { createContext, useContext, useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton } from '@mui/material';
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';
import BoltRoundedIcon from '@mui/icons-material/BoltRounded';
import GitHubIcon from '@mui/icons-material/GitHub';
import LockRoundedIcon from '@mui/icons-material/LockRounded';
import MailRoundedIcon from '@mui/icons-material/MailRounded';
import PieChartRoundedIcon from '@mui/icons-material/PieChartRounded';
import TrendingUpRoundedIcon from '@mui/icons-material/TrendingUpRounded';
import VisibilityRoundedIcon from '@mui/icons-material/VisibilityRounded';
import VisibilityOffRoundedIcon from '@mui/icons-material/VisibilityOffRounded';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { api, errorMessage } from '../api.js';
import './login.css';

const Auth = createContext(null);
export const useAuth = () => useContext(Auth);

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
  const location = useLocation();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [help, setHelp] = useState('');
  if (user) return <Navigate to={location.state?.from || '/'} replace />;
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
