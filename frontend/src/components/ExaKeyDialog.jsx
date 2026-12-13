import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { api, searchError } from '../api.js';

export default function ExaKeyDialog({ replacing, onClose, onSaved }) {
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event) {
    event.preventDefault();
    if (saving || !key.trim()) return;
    setSaving(true);
    setError('');
    try {
      await api.put('/auth/exa-key', { key: key.trim() });
      setKey('');
      onSaved();
    } catch (error) {
      setError(searchError(error));
    } finally { setSaving(false); }
  }

  return <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="exa-key-title">
    <form onSubmit={save}>
      <DialogTitle id="exa-key-title">{replacing ? 'Update your Exa API key' : 'Connect your Exa API key'}</DialogTitle>
      <DialogContent><Stack spacing={2}>
        <Typography color="text.secondary">Your searches use your Exa account. You can create a key in the <a href="https://dashboard.exa.ai/api-keys" target="_blank" rel="noreferrer">Exa dashboard</a>.</Typography>
        <TextField autoFocus required fullWidth type="password" label={replacing ? 'New Exa API key' : 'Exa API key'} autoComplete="off" value={key}
          disabled={saving} inputProps={{ maxLength: 512 }} onChange={event => setKey(event.target.value)} />
        {error && <Alert severity="error">{error}</Alert>}
      </Stack></DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button type="submit" variant="contained" disabled={saving || !key.trim()}>{saving ? 'Saving…' : 'Save key'}</Button>
      </DialogActions>
    </form>
  </Dialog>;
}
