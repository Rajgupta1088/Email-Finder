import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import {
  Alert, Autocomplete, Box, Button, Card, CardContent, Checkbox, Chip, CircularProgress, FormControl, FormControlLabel, InputLabel,
  LinearProgress, MenuItem, Select, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography
} from '@mui/material';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { maxCapturePages, maxCaptureQueries, maxCaptureText, maxEmailTarget, maxPagesPerQuery } from '../../../chrome-extension/research-text.js';
import { api, errorMessage, searchError } from '../api.js';
import { ExecutionDetails, FormulaControls } from '../components/FormulaControls.jsx';
import GoogleResearch, { ResearchEmailList, ResearchPasteField } from '../components/GoogleResearch.jsx';
import GoogleResultReader from '../components/GoogleResultReader.jsx';
import PlacesSearch from '../components/PlacesSearch.jsx';
import { useAuth } from './Auth.jsx';
import { templateFields } from '../components/formulaTemplates.js';
import { extractResearchText, googleResearchUrl, researchPasteLimit } from '../research.js';

const targets = [50, 100, 250, 500, 1000];
const maxCategoryTarget = 20000;
const maxWebsiteUrls = 50;
const previewLimit = 5;
const jobPollInterval = 2500;
const terminalStatuses = ['completed', 'partial', 'failed'];
const countries = [
  'Australia', 'Brazil', 'Canada', 'France', 'Germany', 'India', 'Ireland', 'Italy',
  'Japan', 'Mexico', 'Netherlands', 'New Zealand', 'Singapore', 'South Africa',
  'Spain', 'United Kingdom', 'United States', 'USA'
];

export default function Finder() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { openExaKeyDialog } = useOutletContext();
  const isAdmin = user.role === 'superadmin';
  const [mode, setMode] = useState('category');
  const [form, setForm] = useState({ category: '', country: '', state: '', city: '', formula: '', formulaCountry: '',
    targetEmails: 100, categoryTarget: '100', emailType: 'business', scanAll: false, expandLocations: true, formulaDomains: [], strategies: [],
    googleQuery: '', googleEmailType: 'all', googleSearchSource: 'links', googleResultText: '',
    serpApiQuery: '', serpApiEmailType: 'business',
    websiteUrls: '', websiteEmailType: 'all', researchFormula: null, researchText: '' });
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [chromeCapture, setChromeCapture] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [locationOptions, setLocationOptions] = useState({ states: [], cities: [] });
  const [resultPreview, setResultPreview] = useState(null);
  const jobId = job?._id;
  const savedEmails = job?.uniqueEmailsFound || 0;
  const previewSize = Math.min(savedEmails, previewLimit);
  const previewEmails = resultPreview?.jobId === jobId ? resultPreview?.emails : undefined;
  const active = Boolean(job && !terminalStatuses.includes(job.status));
  const categoryMode = mode === 'category';
  const formulaMode = mode === 'formula';
  const googleMode = mode === 'google';
  const serpApiMode = mode === 'serpapi';
  const googleLinksMode = googleMode && form.googleSearchSource === 'links';
  const placesMode = mode === 'places';
  const websiteMode = mode === 'websites';
  const researchMode = mode === 'research';
  const scansWebsites = websiteMode || researchMode || googleLinksMode;
  const usesLocation = categoryMode || formulaMode;
  const googleQuery = form.googleQuery.trim();
  const serpApiQuery = form.serpApiQuery.trim();
  const invalidSearchQuery = (googleMode && googleQuery.length < 2) || (serpApiMode && serpApiQuery.length < 2);
  const findings = useMemo(() => extractResearchText(form.researchText), [form.researchText]);
  const gmailCapture = chromeCapture?.gmailOnly;
  const googleFindings = useMemo(() => extractResearchText(form.googleResultText, gmailCapture), [form.googleResultText, gmailCapture]);
  const googleResultUrls = googleFindings.websites;
  const websiteUrls = googleLinksMode ? googleResultUrls : researchMode ? findings.websites :
    [...new Set(form.websiteUrls.split(/\r?\n/).map(url => url.trim()).filter(Boolean))];
  const invalidWebsites = scansWebsites && (!websiteUrls.length || websiteUrls.length > maxWebsiteUrls);
  const categoryTarget = Number(form.categoryTarget);
  const invalidCategoryTarget = categoryMode && (!Number.isInteger(categoryTarget) || categoryTarget < 1 || categoryTarget > maxCategoryTarget);
  const emailTypeKey = serpApiMode ? 'serpApiEmailType' : googleMode ? 'googleEmailType' : scansWebsites ? 'websiteEmailType' : 'emailType';
  const countryKey = formulaMode ? 'formulaCountry' : 'country';
  const formulaPayload = useMemo(() => ({
    mode: 'formula', formula: form.formula, country: form.formulaCountry, targetEmails: form.targetEmails,
    emailDomains: form.formulaDomains, strategies: form.strategies
  }), [form.formula, form.formulaCountry, form.targetEmails, form.formulaDomains, form.strategies]);

  useEffect(() => {
    if (!isAdmin && !user.exaKeyConfigured) openExaKeyDialog();
  }, [isAdmin, user.exaKeyConfigured, openExaKeyDialog]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    function importChromeResults(event) {
      const data = event.data;
      if (event.source !== window || event.origin !== window.location.origin || data?.type !== 'email-finder.chrome-capture' ||
          typeof data.query !== 'string' || data.query.length > 500 || typeof data.text !== 'string' || !data.text.trim() ||
          !Number.isInteger(data.pages) || data.pages < 1 || data.pages > maxCapturePages) return;
      const targeted = Number.isInteger(data.targetEmails) && data.targetEmails >= 1 && data.targetEmails <= maxEmailTarget &&
        Number.isInteger(data.queries) && data.queries >= 1 && data.queries <= maxCaptureQueries;
      if (data.pages > (targeted ? data.queries * maxPagesPerQuery : maxPagesPerQuery)) return;
      setMode('google');
      setForm(current => ({ ...current, googleQuery: data.query, googleSearchSource: 'links',
        googleResultText: data.text.slice(0, targeted ? maxCaptureText : researchPasteLimit) }));
      setChromeCapture({ pages: data.pages, targetEmails: targeted ? data.targetEmails : 0,
        queries: targeted ? data.queries : 1, gmailOnly: targeted && data.gmailOnly === true });
      setError('');
      setJob(current => current && terminalStatuses.includes(current.status) ? null : current);
    }
    window.addEventListener('message', importChromeResults);
    return () => window.removeEventListener('message', importChromeResults);
  }, [isAdmin]);

  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    let timer;
    const poll = async () => {
      timer = undefined;
      if (document.hidden) {
        timer = null;
        return;
      }
      let interval = jobPollInterval;
      try {
        const { data } = await api.get(`/search/${jobId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const updatedJob = data.data.job;
        setJob(updatedJob);
        setError('');
        if (terminalStatuses.includes(updatedJob.status)) return;
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(errorMessage(err));
        interval = 5000;
      }
      timer = window.setTimeout(poll, interval);
    };
    const refreshOnReturn = () => {
      if (timer === undefined) return;
      window.clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    timer = window.setTimeout(poll, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [active, jobId]);

  useEffect(() => {
    if (!jobId || !previewSize) return undefined;
    const controller = new AbortController();
    api.get('/emails', { signal: controller.signal, params: { searchJobId: jobId, limit: previewSize } })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResultPreview({ jobId, emails: data.data.emails });
      }).catch(() => {});
    return () => controller.abort();
  }, [jobId, previewSize]);

  useEffect(() => {
    if (!categoryMode || !form.country.trim()) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await api.get('/search/locations', {
          signal: controller.signal, params: { country: form.country.trim(), state: form.state.trim() || undefined }
        });
        if (!controller.signal.aborted) setLocationOptions(data.data);
      } catch {
        if (!controller.signal.aborted) setLocationOptions({ states: [], cities: [] });
      }
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [categoryMode, form.country, form.state]);

  const change = key => event => setForm(value => ({ ...value, [key]: event.target.value }));
  const changeCountry = country => {
    const next = country.slice(0, 80);
    if (countryKey === 'country' && next !== form.country) setLocationOptions({ states: [], cities: [] });
    setForm(value => ({ ...value, [countryKey]: next,
      ...(countryKey === 'country' && value.country !== next ? { state: '', city: '' } : {}) }));
  };
  const changeState = state => {
    const next = state.slice(0, 120);
    if (next !== form.state) setLocationOptions(value => ({ ...value, cities: [] }));
    setForm(value => value.state === next ? value : { ...value, state: next, city: '' });
  };
  const changeCity = city => setForm(value => ({ ...value, city: city.slice(0, 100) }));
  const changeMode = value => {
    if (!value) return;
    setMode(value);
    setError('');
  };
  const submit = async event => {
    event.preventDefault();
    if (!isAdmin && !user.exaKeyConfigured) {
      openExaKeyDialog();
      return;
    }
    if (submitting || active || invalidCategoryTarget || invalidWebsites || invalidSearchQuery) return;
    setError('');
    setSubmitting(true);
    try {
      const { category, country, state, city, targetEmails } = form;
      const emailType = form[emailTypeKey];
      let payload = { mode, category, country, state, city, emailType, targetEmails: categoryTarget,
        targetBasis: 'published', webResearch: true, scanAll: form.scanAll, expandLocations: form.expandLocations };
      if (scansWebsites) {
        const query = googleLinksMode ? googleQuery : websiteUrls.length === 1 ?
          `Website scan: ${websiteUrls[0]}`.slice(0, 500) : `Website scan (${websiteUrls.length} URLs)`;
        payload = { mode: 'websites', query, websiteUrls, emailType, targetEmails };
      } else if (googleMode) {
        payload = { mode, query: googleQuery, emailType, targetEmails };
      } else if (serpApiMode) {
        payload = { mode: 'google', googleProvider: 'serpapi', query: serpApiQuery, emailType, targetEmails };
      } else if (formulaMode) {
        payload = formulaPayload;
      }
      const { data } = await api.post('/search/start', payload);
      setJob(data.data.job);
    } catch (err) {
      if (err.response?.data?.error?.code === 'EXA_KEY_REQUIRED' && !isAdmin) openExaKeyDialog();
      else setError(searchError(err));
    } finally {
      setSubmitting(false);
    }
  };
  const botJob = job?.targetBasis === 'published';
  const bulk = job?.bulk;
  const verifiedTarget = job?.verificationRequired && !botJob;
  const targetCount = (verifiedTarget ? job?.verifiedEmailsFound : job?.uniqueEmailsFound) || 0;
  const progress = job ? Math.min(100, targetCount / job.targetEmails * 100) : 0;
  const currentLocation = job?.execution?.activeLocation || job;
  const locationLabel = currentLocation && [...new Set([currentLocation.city, currentLocation.state, currentLocation.country].filter(Boolean))].join(', ');
  const hasResults = job && (savedEmails > 0 || ['completed', 'partial'].includes(job.status));
  const csvUrl = botJob && savedEmails > 0 ?
    api.getUri({ url: '/emails/export', params: { format: 'csv', searchJobId: jobId } }) : '';
  const continueBulkSearch = async () => {
    setSubmitting(true);
    setError('');
    try {
      const { data } = await api.post(`/search/${job._id}/continue`);
      setJob(data.data.job);
    } catch (err) {
      setError(searchError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Stack spacing={3} data-chrome-capture="ready">
      <Box className="page-heading">
        <Box><Typography variant="h4">Email Finder</Typography><Typography color="text.secondary" sx={{ mt: 0.6 }}>Find publicly listed business emails on company websites.</Typography></Box>
        {!isAdmin && <Button variant="outlined" onClick={openExaKeyDialog}>{user.exaKeyConfigured ? 'Update Exa key' : 'Add Exa key'}</Button>}
      </Box>
      <Box className={placesMode ? undefined : 'finder-layout'} sx={placesMode ? { maxWidth: 820 } : undefined}>
        <Card className="panel-card finder-form-card"><CardContent>
          <Typography variant="h6" fontWeight={700}>Search criteria</Typography>
          <Box component={placesMode ? 'div' : 'form'} onSubmit={placesMode ? undefined : submit}>
            <Stack spacing={2.2}>
              {isAdmin && <ToggleButtonGroup exclusive fullWidth size="small" color="primary" value={mode} aria-label="Search mode"
                sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)' }, gap: 0.5,
                  '& .MuiToggleButtonGroup-grouped': { minWidth: 0, lineHeight: 1.25, m: 0, border: '1px solid', borderColor: 'divider', borderRadius: 1 } }}
                onChange={(_, value) => changeMode(value)}>
                <ToggleButton type="button" value="category">Auto Finder</ToggleButton>
                <ToggleButton type="button" value="research">Google Research</ToggleButton>
                <ToggleButton type="button" value="websites">Website Emails</ToggleButton>
                <ToggleButton type="button" value="formula">Formula Search</ToggleButton>
                <ToggleButton type="button" value="places">Google Maps</ToggleButton>
                <ToggleButton type="button" value="google">Google Search</ToggleButton>
                <ToggleButton type="button" value="serpapi">SerpApi</ToggleButton>
              </ToggleButtonGroup>}
              {placesMode ? <PlacesSearch onScanWebsites={() => changeMode('websites')} /> : <>
              {researchMode ? <GoogleResearch form={form} change={change} setForm={setForm} findings={findings} maxWebsites={maxWebsiteUrls} />
              : websiteMode ? <TextField required multiline minRows={4} maxRows={10} label="Company website URLs"
                  placeholder="https://company.com/contact" value={form.websiteUrls} onChange={change('websiteUrls')}
                  error={websiteUrls.length > maxWebsiteUrls} helperText={websiteUrls.length > maxWebsiteUrls ? `Enter up to ${maxWebsiteUrls} website URLs.` :
                    `Enter up to ${maxWebsiteUrls} public company website URLs, one per line. Emails and their source pages appear in Search History.`} />
              : serpApiMode ? <TextField required label="SerpApi search query" placeholder="e.g. Logistics companies in Mumbai"
                  value={form.serpApiQuery} onChange={change('serpApiQuery')} inputProps={{ minLength: 2, maxLength: 500 }}
                  helperText="Searches Google results through SerpApi and scans the websites for emails. Each result page uses a SerpApi request." />
              : googleMode ? <>
                <TextField required label="Google search query" placeholder={'care in [Belleville] "gmail.com" -org -edu -gov'}
                  value={form.googleQuery} onChange={change('googleQuery')}
                  inputProps={{ minLength: 2, maxLength: 500, 'data-chrome-capture-query': googleLinksMode ? '' : undefined }} />
                <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-label="Google results source"
                  value={form.googleSearchSource} onChange={(_, value) => {
                    if (!value) return;
                    setForm(current => ({ ...current, googleSearchSource: value }));
                    setError('');
                  }}>
                  <ToggleButton type="button" value="links">Chrome / Paste results</ToggleButton>
                  <ToggleButton type="button" value="automatic">Automatic Google search</ToggleButton>
                </ToggleButtonGroup>
                {googleLinksMode ? <>
                  <Box><Button variant="outlined" href={googleResearchUrl(googleQuery)} target="_blank" rel="noopener noreferrer"
                    disabled={googleQuery.length < 2} endIcon={<OpenInNewRoundedIcon />}>Open Google</Button></Box>
                  <Typography variant="body2" color="text.secondary">
                    Open the Chrome helper and choose Start automatic capture. Set an email target to try query variations automatically.
                  </Typography>
                  <ResearchPasteField label="Google result text or links" value={form.googleResultText}
                    maxLength={Math.max(researchPasteLimit, form.googleResultText.length)}
                    onChange={value => {
                      setChromeCapture(null);
                      setForm(current => ({ ...current, googleResultText: value }));
                    }}
                    error={googleResultUrls.length > maxWebsiteUrls}
                    helperText={googleResultUrls.length > maxWebsiteUrls ? `Keep up to ${maxWebsiteUrls} links to scan websites. Email extraction is available for the full paste.` :
                      'Copy results from Google and paste them here. Append each page to extract emails from all the text.'} />
                  {form.googleResultText.trim() && <Typography variant="body2" color="text.secondary" role="status">
                    {chromeCapture && `${chromeCapture.pages} Google ${chromeCapture.pages === 1 ? 'page' : 'pages'} imported from Chrome · `}
                    {chromeCapture?.targetEmails > 0 && `${chromeCapture.queries} ${chromeCapture.queries === 1 ? 'query' : 'queries'} tried · `}
                    {googleResultUrls.length} website links · {googleFindings.emails.length}
                    {chromeCapture?.targetEmails > 0 ? ` / ${chromeCapture.targetEmails} unique ${gmailCapture ? 'Gmail addresses' : 'emails'} found` :
                      ' emails found in pasted text'}
                  </Typography>}
                  {googleFindings.emails.length > 0 && <ResearchEmailList emails={googleFindings.emails} label="Emails found in pasted Google results" />}
                </> : <GoogleResultReader query={googleQuery} />}
              </>
              : formulaMode ? <FormulaControls form={form} change={change} setForm={setForm} payload={formulaPayload} /> :
                <TextField required label="Business category" placeholder="e.g. Software development" value={form.category}
                  onChange={change('category')} inputProps={{ maxLength: 100 }}
                  helperText="Enter an industry. To scan a specific company, use Website Emails." />}
              {usesLocation && <Autocomplete
                freeSolo
                options={countries}
                value={form[countryKey]}
                onChange={(_, value) => changeCountry(value || '')}
                onInputChange={(_, value) => changeCountry(value)}
                renderInput={params => <TextField {...params} required={!formulaMode} label={formulaMode ? 'Country (optional)' : 'Country'} placeholder="Select or type a country" inputProps={{ ...params.inputProps, maxLength: 80 }} />}
              />}
              {categoryMode && <Box className="form-row">
                <Autocomplete freeSolo fullWidth options={locationOptions.states} value={form.state} inputValue={form.state}
                  onChange={(_, value) => changeState(value || '')} onInputChange={(_, value) => changeState(value)}
                  renderInput={params => <TextField {...params} label="State / province (optional)" placeholder="Select or type a state"
                    inputProps={{ ...params.inputProps, maxLength: 120 }} />} />
                <Autocomplete freeSolo fullWidth options={locationOptions.cities} value={form.city} inputValue={form.city}
                  onChange={(_, value) => changeCity(value || '')} onInputChange={(_, value) => changeCity(value)}
                  renderInput={params => <TextField {...params} label="City (optional)" placeholder="Select or type a city"
                    inputProps={{ ...params.inputProps, maxLength: 100 }} />} />
              </Box>}
              {error && <Alert severity="error">{error}</Alert>}
              {(!researchMode || findings.websites.length > 0) && <>
              <Box className={formulaMode ? undefined : 'form-row'}>
                {categoryMode ? <TextField fullWidth required type="number" label="Target emails" value={form.categoryTarget}
                  onChange={change('categoryTarget')} error={Boolean(form.categoryTarget) && invalidCategoryTarget}
                  helperText={invalidCategoryTarget ? 'Enter a whole number from 1 to 20,000.' :
                    categoryTarget > 1000 ? `${Math.ceil(categoryTarget / 100)} batches of up to 100 new emails` : undefined}
                  inputProps={{ min: 1, max: maxCategoryTarget, step: 1 }} />
                  : <FormControl fullWidth><InputLabel>Target emails</InputLabel><Select label="Target emails" value={form.targetEmails} onChange={change('targetEmails')}>{targets.map(target => <MenuItem key={target} value={target}>{target} emails</MenuItem>)}</Select></FormControl>}
                {!formulaMode && <FormControl fullWidth><InputLabel>Email domain</InputLabel><Select label="Email domain" value={form[emailTypeKey]}
                  onChange={change(emailTypeKey)}><MenuItem value="business">Business domains</MenuItem><MenuItem value="all">All domains</MenuItem><MenuItem value="gmail">Gmail only</MenuItem></Select></FormControl>}
              </Box>
              {categoryMode && <Stack>
                <FormControlLabel label="Keep searching this country until the target is reached, starting with nearby cities in the same state" control={<Checkbox checked={form.expandLocations}
                  onChange={event => setForm(value => ({ ...value, expandLocations: event.target.checked }))} />} />
                <FormControlLabel label={form.expandLocations ? 'Scan more result pages in each city' : 'Keep scanning the current location after reaching the target'} control={<Checkbox checked={form.scanAll}
                  onChange={event => setForm(value => ({ ...value, scanAll: event.target.checked }))} />} />
              </Stack>}
              <Button type="submit" variant="contained" size="large" startIcon={submitting ? <CircularProgress size={18} color="inherit" /> : <SearchRoundedIcon />}
                disabled={submitting || active || invalidCategoryTarget || invalidWebsites ||
                  (formulaMode && templateFields(form.formula).length > 0) || invalidSearchQuery}>
                {submitting ? 'Starting search…' : categoryMode ? 'Start bot' : googleLinksMode ? 'Scan Google result websites' :
                  scansWebsites ? 'Find emails on websites' : serpApiMode ? 'Search with SerpApi' :
                    googleMode ? 'Scan websites from Google results' : 'Start email search'}
              </Button>
              <Typography variant="caption" color="text.secondary">{categoryMode ?
                'The bot searches the web with multiple queries and scans company sites. The target counts unique published emails.' :
                'The target counts mailboxes confirmed by the receiving mail server. Results depend on available public sources and the search budget.'}</Typography>
              </>}
              </>}
            </Stack>
          </Box>
        </CardContent></Card>
        {!placesMode && <Card className="progress-card"><CardContent>
          <Box className="progress-illustration"><SearchRoundedIcon /></Box>
          <Typography variant="h6" fontWeight={700}>{job ? (job.progress?.phase || job.status) : 'Ready when you are'}</Typography>
          <Typography color="text.secondary" variant="body2" sx={{ mt: 0.7, overflowWrap: 'anywhere' }}>
            {job ? (job.mode === 'formula' ? [job.query, job.country].filter(Boolean).join(' · ') : [job.category, locationLabel].filter(Boolean).join(' · ')) : 'Your search status and discovery counts will appear here.'}
          </Typography>
          {job && <>
            <LinearProgress aria-label="Email target progress" variant="determinate" value={progress} sx={{ my: 2.5, height: 7, borderRadius: 8 }} />
            <Box className="progress-stats">
              {job.execution && job.mode !== 'websites' && <>
                <Box><strong>{job.execution.generatedQueries}</strong><span>Queries generated</span></Box>
                <Box><strong>{job.execution.completedQueries}</strong><span>Queries completed</span></Box>
                {(job.execution.resultPages > 0 || job.execution.provider === 'google') && <Box><strong>{job.execution.resultPages ?? 0}</strong><span>{job.execution.provider === 'exa' ? 'Web searches run' : 'Search result pages'}</span></Box>}
                <Box><strong>{job.execution.searchResults}</strong><span>Search results found</span></Box>
              </>}
              <Box><strong>{job.execution?.uniqueWebsites ?? (job.totalWebsitesFound || 0)}</strong><span>Unique websites found</span></Box>
              <Box><strong>{job.execution?.websitesProcessed ?? (job.progress?.websitesCrawled || 0)}</strong><span>Websites processed</span></Box>
              {bulk ? <Box><strong>{job.execution?.locationsCompleted ?? 0}</strong><span>Locations searched</span></Box> :
                job.execution?.locationsSearched?.length > 0 && <Box><strong>{job.execution.locationsSearched.length}</strong><span>Locations searched</span></Box>}
              <Box><strong>{job.execution?.emailsExtracted ?? (job.progress?.emailsExtracted || 0)}</strong><span>Emails extracted</span></Box>
              <Box><strong>{targetCount.toLocaleString()} / {job.targetEmails.toLocaleString()}</strong><span>{verifiedTarget ? 'Verified emails' : bulk ? 'New emails saved' : 'Unique emails saved'}</span></Box>
              {verifiedTarget && <Box><strong>{job.uniqueEmailsFound || 0}</strong><span>Unique business emails</span></Box>}
              {botJob && job.verificationRequired && <Box><strong>{job.verifiedEmailsFound || 0}</strong><span>Verified emails</span></Box>}
              {job.execution && <>
                <Box><strong>{job.execution.domainValidatedEmails}</strong><span>Domain-validated emails</span></Box>
                <Box><strong>{job.execution.duplicatesRemoved}</strong><span>Duplicates removed</span></Box>
              </>}
              <Box><strong>{job.execution?.failedRequests ?? (job.failedWebsites || 0)}</strong><span>Failed requests</span></Box>
            </Box>
            {bulk && <Stack direction="row" gap={1} flexWrap="wrap" sx={{ mt: 2 }} aria-label="Batch progress">
              <Chip label={`${bulk.completed} of ${bulk.planned} batches complete`} color="primary" variant="outlined" />
              {active && <Chip label={`${bulk.running} running · ${bulk.queued} queued`} variant="outlined" />}
              {bulk.incomplete > 0 && <Chip label={`${bulk.incomplete} incomplete`} variant="outlined" />}
            </Stack>}
            {previewEmails?.length > 0 && <Box sx={{ mt: 2 }}>
              <Typography variant="subtitle2">Saved emails</Typography>
              <Stack component="ul" spacing={0.5} sx={{ m: 0, mt: 0.5, p: 0, listStyle: 'none', overflowWrap: 'anywhere' }}>
                {previewEmails.map(email => <Typography component="li" key={email._id} variant="body2">{email.email}</Typography>)}
              </Stack>
            </Box>}
            <ExecutionDetails execution={job.execution} />
            {job.error && <Alert severity={job.status === 'partial' ? 'warning' : 'error'} sx={{ mt: 2 }}>{job.error}</Alert>}
            {job.canResume && <Button fullWidth disabled={submitting}
              onClick={continueBulkSearch} variant="outlined" sx={{ mt: 2 }}>Resume search</Button>}
            {hasResults && <Button onClick={() => navigate(`/history/${jobId}`)} fullWidth variant="outlined" sx={{ mt: 2.5 }}>View discovered emails</Button>}
            {csvUrl && <Button href={csvUrl} fullWidth variant="contained" startIcon={<DownloadRoundedIcon />} sx={{ mt: 1 }}>Download found emails CSV</Button>}
            {job.status === 'failed' && <Chip label="Job failed" color="error" sx={{ mt: 2 }} />}
          </>}
        </CardContent></Card>}
      </Box>
    </Stack>
  );
}
