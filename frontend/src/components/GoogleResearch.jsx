import { useState } from 'react';
import { Alert, Box, Button, Stack, TextField, Typography } from '@mui/material';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { buildResearchFormula, extractResearchText, googleResearchUrl, researchEmailCsv, researchPasteLimit } from '../research.js';

export function ResearchPasteField({ label, value, onChange, helperText, error, maxLength = researchPasteLimit }) {
  function pasteLinks(event) {
    const html = event.clipboardData.getData('text/html');
    if (!html || html.length > maxLength * 5) return;
    const template = document.createElement('template');
    template.innerHTML = html;
    const plain = event.clipboardData.getData('text/plain');
    const existing = extractResearchText(plain);
    const links = [...new Set([...template.content.querySelectorAll('a[href]')]
      .map(anchor => anchor.getAttribute('href'))
      .map(href => href.startsWith('/url?') ? `https://www.google.com${href}` : href)
      .filter(href => /^https?:\/\/|^mailto:/i.test(href)))];
    const extracted = extractResearchText(links.join('\n'));
    const additions = [...extracted.websites.filter(url => !existing.websites.includes(url)),
      ...extracted.emails.filter(email => !existing.emails.includes(email))];
    if (!additions.length) return;

    event.preventDefault();
    const { value, selectionStart, selectionEnd } = event.target;
    const inserted = [plain, ...additions].filter(Boolean).join('\n');
    onChange(`${value.slice(0, selectionStart)}${inserted}${value.slice(selectionEnd)}`.slice(0, maxLength));
  }

  return <TextField fullWidth multiline minRows={5} maxRows={12} label={label} value={value}
    onChange={event => onChange(event.target.value)} onPaste={pasteLinks}
    inputProps={{ maxLength }} helperText={helperText} error={error} />;
}

export function ResearchEmailList({ emails, label }) {
  const [copyStatus, setCopyStatus] = useState('');
  const text = emails.join('\n');

  async function copyEmails() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus({ text, message: 'Emails copied.' });
    } catch {
      setCopyStatus({ text, message: 'Clipboard access is unavailable. Use Download CSV.' });
    }
  }

  function downloadEmails() {
    const file = new Blob([researchEmailCsv(emails)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(file);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'pasted-emails.csv';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <>
    <TextField fullWidth multiline maxRows={5} label={label} value={text} slotProps={{ input: { readOnly: true } }} />
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
      <Button type="button" variant="outlined" onClick={copyEmails}>Copy emails</Button>
      <Button type="button" variant="outlined" onClick={downloadEmails}>Download CSV</Button>
    </Stack>
    {copyStatus?.text === text && <Typography role="status" variant="body2">{copyStatus.message}</Typography>}
  </>;
}

export default function GoogleResearch({ form, change, setForm, findings, maxWebsites }) {
  const generated = buildResearchFormula(form);
  const formula = form.researchFormula ?? generated;
  const googleUrl = googleResearchUrl(formula);

  return <Stack spacing={2}>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
      <TextField fullWidth label="Business category" placeholder="Logistics companies" value={form.category}
        onChange={change('category')} inputProps={{ maxLength: 100 }} />
      <TextField fullWidth label="City" placeholder="Ghaziabad" value={form.city}
        onChange={change('city')} inputProps={{ maxLength: 100 }} />
      <TextField fullWidth label="Country" placeholder="India" value={form.country}
        onChange={change('country')} inputProps={{ maxLength: 80 }} />
    </Stack>
    <TextField fullWidth multiline minRows={2} label="Google search formula" value={formula}
      onChange={change('researchFormula')} inputProps={{ maxLength: 500 }} />
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
      <Button type="button" variant="outlined" href={googleUrl} target="_blank" rel="noopener noreferrer"
        disabled={!googleUrl} endIcon={<OpenInNewRoundedIcon />}>Open Google</Button>
      {form.researchFormula != null && generated && <Button type="button" size="small"
        onClick={() => setForm(current => ({ ...current, researchFormula: null }))}>Use generated formula</Button>}
    </Stack>
    <ResearchPasteField label="Paste copied text or website links" value={form.researchText}
      onChange={value => setForm(current => ({ ...current, researchText: value }))}
      helperText="Copy the text or links you choose in your browser, then paste them here." />
    {form.researchText.trim() && <>
      <Typography variant="body2" color="text.secondary" aria-live="polite">
        {findings.websites.length} website links and {findings.emails.length} unchecked emails found in your paste.
      </Typography>
      {findings.websites.length > maxWebsites && <Alert severity="warning">Keep up to {maxWebsites} website links per scan.</Alert>}
      {findings.websites.length > 0 && <Box component="details">
        <Typography component="summary" variant="body2">Review website links</Typography>
        <Box component="ul" sx={{ maxHeight: 180, overflow: 'auto', overflowWrap: 'anywhere', pl: 3 }}>
          {findings.websites.map(url => <Typography key={url} component="li" variant="body2">{url}</Typography>)}
        </Box>
      </Box>}
      {findings.emails.length > 0 && <ResearchEmailList emails={findings.emails} label="Emails found in pasted text" />}
    </>}
  </Stack>;
}
