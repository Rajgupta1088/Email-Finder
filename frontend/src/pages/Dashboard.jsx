import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert, Box, Button, Card, CardContent, CircularProgress, Grid, Stack, Typography
} from '@mui/material';
import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import TodayRoundedIcon from '@mui/icons-material/TodayRounded';
import { api, errorMessage } from '../api.js';

const metricCards = [
  { key: 'totalEmails', label: 'Total emails discovered', icon: <MailOutlineRoundedIcon />, tone: 'purple' },
  { key: 'totalJobs', label: 'Total search jobs', icon: <SearchRoundedIcon />, tone: 'blue' },
  { key: 'emailsToday', label: 'Emails discovered today', icon: <TodayRoundedIcon />, tone: 'green' }
];

export default function Dashboard() {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/dashboard/stats').then(({ data }) => setStats(data.data)).catch(err => setError(errorMessage(err))).finally(() => setLoading(false));
  }, []);

  return (
    <Stack spacing={3}>
      <Box className="page-heading">
        <Box>
          <Typography variant="h4">Good to see you</Typography>
          <Typography color="text.secondary" sx={{ mt: 0.6 }}>Discover publicly listed business contacts in a few simple steps.</Typography>
        </Box>
        <Button component={Link} to="/finder" variant="contained" startIcon={<SearchRoundedIcon />}>New search</Button>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      <Grid container spacing={2.2}>
        {metricCards.map(card => (
          <Grid item xs={12} sm={4} key={card.key}>
            <Card className="metric-card"><CardContent>
              <Box className={`metric-icon ${card.tone}`}>{card.icon}</Box>
              <Typography className="metric-label">{card.label}</Typography>
              <Typography variant="h4" className="metric-number">
                {loading ? <CircularProgress size={26} /> : (stats?.[card.key] ?? 0).toLocaleString()}
              </Typography>
            </CardContent></Card>
          </Grid>
        ))}
      </Grid>
      <Grid container spacing={2.2}>
        <Grid item xs={12} lg={8}>
          <Card className="panel-card">
            <CardContent>
              <Box className="section-heading">
                <Box><Typography variant="h6" fontWeight={700}>Recent searches</Typography><Typography variant="body2" color="text.secondary">Your latest discovery jobs</Typography></Box>
                <Button component={Link} to="/history" endIcon={<ArrowForwardRoundedIcon />}>View history</Button>
              </Box>
              {loading ? <Box className="center-state"><CircularProgress /></Box> : stats?.recentSearches?.length ? (
                <Box className="recent-list">
                  {stats.recentSearches.map(job => {
                    const verifiedTarget = job.verificationRequired && job.targetBasis !== 'published';
                    const count = verifiedTarget ? job.verifiedEmailsFound : job.uniqueEmailsFound;
                    return (
                      <Box className="recent-row" key={job._id}>
                        <Box className="recent-mark"><SearchRoundedIcon /></Box>
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Typography fontWeight={650} noWrap>{job.category}</Typography>
                          <Typography variant="body2" color="text.secondary">{[job.city, job.country].filter(Boolean).join(', ') || 'No location'}</Typography>
                        </Box>
                        <Box className="recent-count"><Typography fontWeight={700}>{count || 0} / {job.targetEmails}</Typography><Typography variant="caption" color="text.secondary">{verifiedTarget ? 'verified' : 'emails'}</Typography></Box>
                        <span className={`status-pill status-${job.status}`}>{job.status}</span>
                        <Button component={Link} to={`/history/${job._id}`} size="small">Open</Button>
                      </Box>
                    );
                  })}
                </Box>
              ) : <Box className="empty-state"><Typography>No searches yet</Typography><Button component={Link} to="/finder" sx={{ mt: 1 }}>Start your first search</Button></Box>}
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={12} lg={4}>
          <Card className="welcome-card"><CardContent>
            <Box className="welcome-spark"><SearchRoundedIcon /></Box>
            <Typography variant="h6" fontWeight={700}>Start finding emails</Typography>
            <Typography color="text.secondary" variant="body2" sx={{ mt: 1, mb: 2.5 }}>Enter a business category and location. AppLogix searches configured public engines and scans accessible contact pages.</Typography>
            <Button component={Link} to="/finder" fullWidth variant="contained">Create a search</Button>
          </CardContent></Card>
        </Grid>
      </Grid>
    </Stack>
  );
}
