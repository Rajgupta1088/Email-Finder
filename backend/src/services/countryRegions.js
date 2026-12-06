const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const countryCodes = new Map([['usa', 'us'], ['uk', 'gb'], ['uae', 'ae']]);
for (const first of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  for (const second of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const code = first + second;
    const name = regions.of(code);
    if (name && !['EU', 'UN', 'QO', 'EZ', 'XA', 'XB', 'ZZ'].includes(code)) {
      countryCodes.set(name.toLowerCase(), code.toLowerCase());
      countryCodes.set(code.toLowerCase(), code.toLowerCase());
    }
  }
}

export const countryCode = value => countryCodes.get(value.toLowerCase());
