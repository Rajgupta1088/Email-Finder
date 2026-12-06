import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  AppBar, Avatar, Box, Divider, Drawer, IconButton, List, ListItemButton, ListItemIcon,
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

const drawerWidth = 250;
const navigation = [
  { label: 'Dashboard', path: '/', icon: <DashboardRoundedIcon /> },
  { label: 'Email Finder', path: '/finder', icon: <SearchRoundedIcon /> },
  { label: 'Search History', path: '/history', icon: <HistoryRoundedIcon /> },
  { label: 'Email Results', path: '/emails', icon: <MailOutlineRoundedIcon /> }
];

export default function AppShell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const theme = useTheme();
  const mobile = useMediaQuery(theme.breakpoints.down('md'));
  const location = useLocation();

  const drawer = (
    <Box className="sidebar-inner">
      <Box className="brand">
        <Box className="brand-mark"><AutoAwesomeRoundedIcon /></Box>
        <Box>
          <Typography className="brand-name">AppLogix</Typography>
          <Typography className="brand-caption">AI EMAIL FINDER</Typography>
        </Box>
      </Box>
      <Typography className="nav-section">WORKSPACE</Typography>
      <List className="nav-list" disablePadding>
        {navigation.map(item => (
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

  const pageTitle = navigation.find(item => item.path === location.pathname)?.label ||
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
            <Typography variant="subtitle1" fontWeight={700}>{pageTitle}</Typography>
            <Box sx={{ flex: 1 }} />
            <Typography className="topbar-label">Discovery workspace</Typography>
            <Avatar className="user-avatar">A</Avatar>
          </Toolbar>
        </AppBar>
        <Box component="main" className="page-content"><Outlet /></Box>
      </Box>
    </Box>
  );
}
