import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
import AppShell from './components/AppShell.jsx';
import { AuthProvider, Login, SignInRequired } from './pages/Auth.jsx';

const Users = lazy(() => import('./pages/Users.jsx'));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Finder = lazy(() => import('./pages/Finder.jsx'));
const History = lazy(() => import('./pages/History.jsx'));
const EmailResults = lazy(() => import('./pages/EmailResults.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const PlacesInformation = lazy(() => import('./pages/PlacesInformation.jsx'));
const KeepAlive = lazy(() => import('./pages/KeepAlive.jsx'));

export default function App() {
  return (
    <AuthProvider><Routes>
      <Route path="login" element={<Login />} />
      <Route element={<SignInRequired />}>
      <Route element={<AppShell />}>
        <Route path="users" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><Users /></Suspense>} />
        <Route index element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><Dashboard /></Suspense>} />
        <Route path="finder" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><Finder /></Suspense>} />
        <Route path="history" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><History /></Suspense>} />
        <Route path="history/:jobId" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><EmailResults /></Suspense>} />
        <Route path="emails" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><EmailResults /></Suspense>} />
        <Route path="settings" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><Settings /></Suspense>} />
        <Route path="keep-alive" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><KeepAlive /></Suspense>} />
        <Route path="places-information" element={<Suspense fallback={<Box className="center-state"><CircularProgress /></Box>}><PlacesInformation /></Suspense>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
      </Route>
    </Routes></AuthProvider>
  );
}
