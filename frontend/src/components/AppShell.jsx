import { lazy, Suspense, useCallback, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  AppBar, Avatar, Box, Button, Divider, Drawer, IconButton, List, ListItemButton, ListItemIcon,
  ListItemText, Toolbar, Typography, useMediaQuery
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import DashboardRoundedIcon from '@mui/icons-material/DashboardRounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded';
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import MenuRoundedIcon from '@mui/icons-material/MenuRounded';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import MonitorHeartOutlinedIcon from '@mui/icons-material/MonitorHeartOutlined';
import KeyRoundedIcon from '@mui/icons-material/KeyRounded';
import { useAuth } from '../pages/Auth.jsx';
import { api } from '../api.js';

const ExaKeyDialog = lazy(() => import('./ExaKeyDialog.jsx'));

const drawerWidth = 250;
const navigation = [
  { label: 'Dashboard', path: '/', icon: <DashboardRoundedIcon /> },
  { label: 'Email Finder', path: '/finder', icon: <SearchRoundedIcon /> },
  { label: 'Search History', path: '/history', icon: <HistoryRoundedIcon /> },
  { label: 'Email Results', path: '/emails', icon: <MailOutlineRoundedIcon /> }
];

export default function AppShell() {
  const { user, setUser } = useAuth();
  const [logoutError, setLogoutError] = useState(false);
  const [exaDialogOpen, setExaDialogOpen] = useState(false);
  const openExaKeyDialog = useCallback(() => setExaDialogOpen(true), []);
  const canEditExaKey = user.role === 'user';
  const exaActionLabel = user.exaKeyConfigured ? 'Update Exa key' : 'Add Exa key';
  const links = user.role === 'superadmin' ? [
    ...navigation,
    { label: 'User Management', path: '/users', icon: <SettingsOutlinedIcon /> },
    { label: 'Auto Keep-Alive', path: '/keep-alive', icon: <MonitorHeartOutlinedIcon /> }
  ] : navigation;
  async function logout() {
    try { await api.post('/auth/logout'); setUser(null); }
    catch { setLogoutError(true); }
  }
  const [mobileOpen, setMobileOpen] = useState(false);
  const theme = useTheme();
  const mobile = useMediaQuery(theme.breakpoints.down('md'));
  const location = useLocation();

  const drawer = (
    <Box className="sidebar-inner">
      <Box className="brand">
        <Box className="brand-mark"><AutoAwesomeRoundedIcon /></Box>
        <Box>
          <Typography className="brand-name">Email Marketing CMS</Typography>
        </Box>
      </Box>
      <Typography className="nav-section">WORKSPACE</Typography>
      <List className="nav-list" disablePadding>
        {links.map(item => (
          <ListItemButton
            component={NavLink}
            to={item.path}
            key={item.path}
            end={item.path === '/'}
            className={`nav-item ${location.pathname === item.path || (item.path === '/history' && location.pathname.startsWith('/history/')) ? 'active' : ''}`}
            onClick={() => setMobileOpen(false)}
          >
            <ListItemIcon>{item.icon}</ListItemIcon>
            <ListItemText primary={item.label} />
          </ListItemButton>
        ))}
      </List>
      <Box className="sidebar-bottom">
        <Divider />
        <ListItemButton
          component={NavLink}
          to="/settings"
          className={`nav-item ${location.pathname === '/settings' ? 'active' : ''}`}
          onClick={() => setMobileOpen(false)}
        >
          <ListItemIcon><SettingsOutlinedIcon /></ListItemIcon>
          <ListItemText primary="Settings" />
        </ListItemButton>
        <Box className="sidebar-note">
          <Typography variant="caption" fontWeight={700}>Public data only</Typography>
          <Typography variant="caption" display="block">Emails are discovered from publicly accessible pages. They are not verified.</Typography>
        </Box>
      </Box>
    </Box>
  );

  const pageTitle = links.find(item => item.path === location.pathname)?.label ||
    (location.pathname.startsWith('/history/') ? 'Search Results' : 'Settings');

  return (
    <Box className="app-root">
      <Drawer
        variant={mobile ? 'temporary' : 'permanent'}
        open={mobile ? mobileOpen : true}
        onClose={() => setMobileOpen(false)}
        ModalProps={{ keepMounted: true }}
        sx={{ '& .MuiDrawer-paper': { width: drawerWidth, boxSizing: 'border-box' } }}
      >
        {drawer}
      </Drawer>
      <Box className="main-column" sx={{ ml: { md: `${drawerWidth}px` } }}>
        <AppBar position="sticky" color="inherit" elevation={0} className="topbar">
          <Toolbar className="topbar-content">
            {mobile && <IconButton onClick={() => setMobileOpen(true)} edge="start" sx={{ mr: 1 }}><MenuRoundedIcon /></IconButton>}
            <Typography variant="subtitle1" fontWeight={700} noWrap>{pageTitle}</Typography>
            <Box sx={{ flex: 1 }} />
            {logoutError && <Typography color="error" variant="caption">Sign-out failed</Typography>}
            {canEditExaKey && <Button onClick={openExaKeyDialog} aria-label={exaActionLabel}
              sx={{ mr: 1, gap: 0.75, flexShrink: 0, minWidth: { xs: 36, sm: 'auto' }, whiteSpace: 'nowrap' }}>
              <KeyRoundedIcon fontSize="small" />
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{exaActionLabel}</Box>
            </Button>}
            <Avatar className="user-avatar" aria-label={user.email}>{user.email[0].toUpperCase()}</Avatar>
            <Button onClick={logout} sx={{ flexShrink: 0 }}>Sign out</Button>
          </Toolbar>
        </AppBar>
        <Box component="main" className="page-content"><Outlet context={{ openExaKeyDialog }} /></Box>
      </Box>
      {canEditExaKey && exaDialogOpen && <Suspense fallback={null}>
        <ExaKeyDialog replacing={user.exaKeyConfigured} onClose={() => setExaDialogOpen(false)} onSaved={() => {
          setUser(current => current?.email === user.email ? { ...current, exaKeyConfigured: true } : current);
          setExaDialogOpen(false);
        }} />
      </Suspense>}
    </Box>
  );
}
