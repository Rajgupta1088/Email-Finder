import { useEffect, useRef, useState } from 'react';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Autocomplete, Box, Button, LinearProgress,
  MenuItem, Stack, TextField, Typography
} from '@mui/material';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { api, searchError } from '../api.js';
import presetCatalog from './formula-presets.txt?raw';
import { fillFormulaTemplate, readFormulaPresets, templateFieldLabels, templateFields } from './formulaTemplates.js';

const formulaExample = 'care in [Belleville] "gmail.com" -org -edu -gov';
const presets = readFormulaPresets(presetCatalog);
const operators = {
  'AND': ' AND "keyword"', 'OR group': ' ("keyword" OR "alternative")', 'site:': ' site:company.com',
  '-site:': ' -site:example.org', 'inurl:': ' inurl:contact', 'intitle:': ' intitle:"Contact us"',
  'intext:': ' intext:"email"', 'filetype:': ' filetype:pdf', 'before:': ' before:2025-01-01', 'after:': ' after:2024-01-01',
  'Wildcard': ' service*', 'Exclude word': ' -jobs', 'Exclude TLDs': ' -org -edu -gov'
};
const strategyLabels = {
  exact: 'Exact search', synonyms: 'Industry variations', location: 'Location', domains: 'Email domains',
  roles: 'Public business mailboxes', official: 'Official websites', contact: 'Contact pages',
  about: 'About and services', directory: 'Business directories', social: 'Public business profiles',
  pdf: 'Brochures and PDFs', country: 'Country domains', negative: 'Negative keyword search'
};
const quote = value => '"' + value.trim().replace(/["\\]/g, '\\$&') + '"';
const emailDomainOptions = ['gmail.com', 'outlook.com', 'yahoo.com', 'hotmail.com', 'icloud.com', 'proton.me'];

export function FormulaControls({ form, change, setForm, payload }) {
  const [preset, setPreset] = useState(null);
  const [presetValues, setPresetValues] = useState({});
  const [presetError, setPresetError] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [test, setTest] = useState(null);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState('');
  const [builder, setBuilder] = useState({ industry: '', location: '' });
  const testRequest = useRef(null);
  const activeTemplate = preset?.template || form.formula;
  const fields = templateFields(activeTemplate);
  const fieldValues = {
    KEYWORD: form.category, CITY: form.city, COUNTRY: form.formulaCountry,
    DOMAIN: form.formulaDomains.length === 1 ? form.formulaDomains[0] : '', ...presetValues
  };
  const hasUnfilledTemplate = templateFields(payload.formula).length > 0;

  useEffect(() => {
    const controller = new AbortController();
    setPreview(null);
    setPreviewError('');
    setTest(null);
    setTestError('');
    setTesting(false);
    if (!payload.formula.trim() || hasUnfilledTemplate) return () => controller.abort();
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await api.post('/search/preview', payload, { signal: controller.signal });
        if (!controller.signal.aborted) setPreview(data.data);
      } catch (error) {
        if (!controller.signal.aborted) setPreviewError(searchError(error));
      }
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); testRequest.current?.abort(); };
  }, [payload, hasUnfilledTemplate]);

  const applyPreset = () => {
    try {
      const formula = fillFormulaTemplate(activeTemplate, fieldValues);
      setForm(value => ({ ...value, formula }));
      setPresetError('');
    } catch (error) {
      setPresetError(error.message);
    }
  };

  const generate = () => {
    const location = builder.location.trim();
    const domains = form.formulaDomains.map(quote);
    const domainCondition = domains.length > 1 ? `(${domains.join(' OR ')})` : domains[0];
    setForm(value => ({ ...value, formula: [quote(builder.industry), location && `in [${location.replace(/[\[\]]/g, '')}]`, domainCondition].filter(Boolean).join(' ').slice(0, 500) }));
  };
  const runTest = async () => {
    const controller = new AbortController();
    testRequest.current = controller;
    setTesting(true);
    setTestError('');
    setTest(null);
    try {
      const { data } = await api.post('/search/test-query', payload, { timeout: 30000, signal: controller.signal });
      if (!controller.signal.aborted) setTest(data.data);
    } catch (error) {
      if (!controller.signal.aborted) setTestError(searchError(error));
    } finally {
      if (testRequest.current === controller && !controller.signal.aborted) setTesting(false);
    }
  };

  return <>
    <Autocomplete options={presets} value={preset} groupBy={option => option.group} disabled={testing}
      getOptionLabel={option => option.template}
      filterOptions={(options, { inputValue }) => {
        const search = inputValue.toLowerCase().trim();
        return options.filter(option => `${option.group} ${option.template}`.toLowerCase().includes(search));
      }}
      onChange={(_, option) => {
        setPreset(option);
        setPresetError('');
        if (option) setForm(value => ({ ...value, formula: option.template }));
      }}
      renderInput={params => <TextField {...params} label="Formula presets" placeholder="Search by pattern or group" />} />
    {!!fields.length && <Stack spacing={1.5}>
      {preset && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{activeTemplate}</Typography>}
      <Box className="form-row">
        {fields.map(key => <TextField key={key} label={templateFieldLabels[key]} value={fieldValues[key] || ''} disabled={testing}
          inputProps={{ maxLength: key === 'COUNTRY' ? 80 : ['WEBSITE', 'DOMAIN', 'TLD'].includes(key) ? 253 : 100 }}
          onChange={event => {
            setPresetValues(values => ({ ...values, [key]: event.target.value }));
            setPresetError('');
          }} />)}
      </Box>
      {presetError && <Alert severity="error">{presetError}</Alert>}
      <Box><Button type="button" variant="outlined" onClick={applyPreset} disabled={testing}>Apply formula</Button></Box>
    </Stack>}
    <TextField required multiline minRows={2} label="Search formula" placeholder={formulaExample} disabled={testing}
      value={form.formula} onChange={event => { setPreset(null); setPresetError(''); change('formula')(event); }} inputProps={{ maxLength: 500 }}
      error={Boolean(previewError)} helperText={previewError || (hasUnfilledTemplate ? 'Fill in the placeholders and apply the formula.' :
        'Use quotes, AND or OR, parentheses, and operators such as inurl: or -site:.')} />
    <Autocomplete multiple freeSolo options={emailDomainOptions} value={form.formulaDomains} disabled={testing}
      onChange={(_, domains) => setForm(value => ({ ...value, formulaDomains: [...new Set(domains.map(domain => domain.trim().toLowerCase()).filter(Boolean))].slice(0, 10) }))}
      renderInput={params => <TextField {...params} label="Email domains" placeholder="Add a domain" helperText="Applies an email-domain filter. Press Enter to add a custom domain." />} />
    <Accordion disableGutters variant="outlined" className="finder-details">
      <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}><Typography fontWeight={650}>Formula builder and operators</Typography></AccordionSummary>
      <AccordionDetails><Stack spacing={2}>
        <Box className="form-row">
          <TextField label="Industry" value={builder.industry} onChange={event => setBuilder(value => ({ ...value, industry: event.target.value }))} inputProps={{ maxLength: 100 }} />
          <TextField label="Location" value={builder.location} onChange={event => setBuilder(value => ({ ...value, location: event.target.value }))} inputProps={{ maxLength: 100 }} />
        </Box>
        <Box><Button type="button" variant="outlined" disabled={testing || !builder.industry.trim()} onClick={generate}>Generate formula</Button></Box>
        <TextField select label="Insert an operator" value="" disabled={testing}
          onChange={event => setForm(value => ({ ...value, formula: (value.formula.trimEnd() + operators[event.target.value]).slice(0, 500) }))}>
          {Object.keys(operators).map(operator => <MenuItem key={operator} value={operator}>{operator}</MenuItem>)}
        </TextField>
      </Stack></AccordionDetails>
    </Accordion>
    <Autocomplete multiple disableCloseOnSelect options={Object.keys(strategyLabels)} value={form.strategies} disabled={testing}
      getOptionLabel={key => strategyLabels[key]}
      onChange={(_, strategies) => setForm(value => ({ ...value, strategies }))}
      renderInput={params => <TextField {...params} label="Search strategies" helperText="Leave empty to use all available strategies." />} />
    {preview?.unsupported && <Alert severity="warning">{preview.unsupported}</Alert>}
    {preview?.queries.length > 0 && <Accordion disableGutters variant="outlined" className="finder-details">
      <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}><Typography fontWeight={650}>Query preview ({preview.queries.length})</Typography></AccordionSummary>
      <AccordionDetails><Stack spacing={1.2}>
        <Box>
          <Typography variant="caption" color="text.secondary">Normalized formula</Typography>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{preview.normalized}</Typography>
        </Box>
        {preview.warnings.map(warning => <Typography key={warning} variant="caption" color="text.secondary">{warning}</Typography>)}
        {preview.queries.map(query => <Box key={query.providerQuery}>
          <Typography variant="caption" color="text.secondary">{strategyLabels[query.strategy]}</Typography>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{query.providerQuery}</Typography>
        </Box>)}
      </Stack></AccordionDetails>
    </Accordion>}
    <Box><Button type="button" variant="outlined" disabled={testing || !preview?.queries.length || Boolean(preview?.unsupported)} onClick={runTest}>
      {testing ? 'Testing query…' : 'Test query'}
    </Button></Box>
    {testing && <LinearProgress aria-label="Testing search provider" />}
    {testError && <Alert severity="error">{testError}</Alert>}
    {test && <Alert severity={test.resultCount ? 'success' : 'info'}>
      {test.query.directUrl ? 'The formula targets this website. Public pages are checked when the search runs.' :
        test.resultCount ? `${test.resultCount} provider results on the first page.` : 'The provider returned zero results on the first page.'}
      {test.websites.length > 0 && <Box component="ul" sx={{ my: 0.5, pl: 2, overflowWrap: 'anywhere' }}>
        {test.websites.map(({ url }, index) => <li key={url + index}><a href={url} target="_blank" rel="noreferrer">{url}</a></li>)}
      </Box>}
    </Alert>}
  </>;
}

export function ExecutionDetails({ execution }) {
  if (!execution) return null;
  const budget = execution.remaining;
  const selectedWebsites = execution.provider === 'websites';
  return <Stack spacing={1.5} sx={{ mt: 2 }}>
    {execution.strategy && <Typography variant="body2" color="text.secondary">Current strategy · {selectedWebsites ? 'Selected websites' : strategyLabels[execution.strategy]}</Typography>}
    {budget && <Typography variant="body2" color="text.secondary">
      Remaining budget · {!selectedWebsites && `${budget.queries} queries, ${budget.providerRequests} provider requests, `}{budget.websites} websites, {budget.crawlPages} crawl pages, {Math.ceil(budget.timeMs / 60000)} min
    </Typography>}
    {execution.verification && <Typography variant="body2" color="text.secondary">
      Mailbox status · {execution.verification.verified} verified, {execution.verification.invalid} invalid, {execution.verification.catch_all} catch-all, {execution.verification.risky} risky, {execution.verification.unknown} unknown, {execution.verification.unverified} unchecked
    </Typography>}
    {execution.warnings?.map(warning => <Alert key={warning} severity="warning">{warning}</Alert>)}
    <Accordion disableGutters variant="outlined" className="finder-details">
      <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}><Typography fontWeight={650}>Search execution logs</Typography></AccordionSummary>
      <AccordionDetails>
        <Stack spacing={0.7} className="finder-log" aria-label="Search execution logs">
          {execution.logs?.length ? execution.logs.map((entry, index) => <Typography key={entry.at + index} variant="body2"
            color={entry.type === 'error' ? 'error.main' : entry.type === 'warning' ? 'warning.dark' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
            {new Date(entry.at).toLocaleTimeString()} · {entry.message}
          </Typography>) : <Typography variant="body2" color="text.secondary">Search activity will appear here.</Typography>}
        </Stack>
        {!selectedWebsites && execution.queries?.length > 0 && <Box component="details" sx={{ mt: 1.5 }}>
          <Typography component="summary" variant="body2">Generated queries</Typography>
          <Box component="ol" sx={{ pl: 3, overflowWrap: 'anywhere' }}>
            {execution.queries.map(item => <Typography key={item.providerQuery} component="li" variant="body2">{item.providerQuery}</Typography>)}
          </Box>
        </Box>}
      </AccordionDetails>
    </Accordion>
  </Stack>;
}
