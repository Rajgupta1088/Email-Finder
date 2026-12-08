const personalDomains = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com',
  'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'icloud.com',
  'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net',
  'mail.com', 'yandex.com', 'yandex.ru'
]);

export function isEmailTypeAllowed(email, emailType) {
  const domain = email.toLowerCase().split('@').at(-1);
  return emailType === 'all' || (emailType === 'gmail' && domain === 'gmail.com') ||
    (emailType === 'business' && !personalDomains.has(domain));
}

export function buildEmailRecord({ email, sourceUrl }, job, location = job) {
  const normalizedEmail = email.toLowerCase();
  const domain = normalizedEmail.split('@').at(-1);
  const emailType = domain === 'gmail.com' ? 'gmail' : personalDomains.has(domain) ? 'other' : 'business';
  return {
    email: normalizedEmail, normalizedEmail, emailType, sourceUrl, category: job.category,
    country: location.country, state: location.state, city: location.city
  };
}
