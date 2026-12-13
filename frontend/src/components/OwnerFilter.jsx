import { useEffect, useState } from 'react';
import { Autocomplete, TextField } from '@mui/material';
import { api, errorMessage } from '../api.js';

export default function OwnerFilter({ value, onChange, disabled }) {
  const [accounts, setAccounts] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api.get('/auth/users', { signal: controller.signal }).then(({ data }) => setAccounts(data.data)).catch(error => {
      if (!controller.signal.aborted) setError(errorMessage(error));
    });
    return () => controller.abort();
  }, []);

  return <Autocomplete size="small" sx={{ minWidth: 220 }} options={accounts} disabled={disabled}
    value={accounts.find(account => account.id === value) || null} onChange={(_, account) => onChange(account?.id || '')}
    getOptionLabel={account => account.email || account.legacyUsername || account.id}
    isOptionEqualToValue={(first, second) => first.id === second.id}
    renderInput={params => <TextField {...params} label="User" placeholder="All users" error={Boolean(error)} helperText={error || undefined} />} />;
}
