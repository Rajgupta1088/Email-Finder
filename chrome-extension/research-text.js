const emailPattern = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/gi;
const absoluteUrlPattern = /https?:\/\/[^\s<>"'`“”]+/gi;

export const maxCaptureQueries = 7;
export const maxPagesPerQuery = 10;
export const maxCapturePages = maxCaptureQueries * maxPagesPerQuery;
export const maxPageText = 19_500;
export const maxCaptureText = maxCapturePages * (maxPageText + 2);
export const maxEmailTarget = 1000;

export function extractResearchEmails(text, gmailOnly = false) {
  const emails = new Set();
  for (const [email] of text.replace(absoluteUrlPattern, ' ').matchAll(emailPattern)) {
    const [local, domain] = email.toLowerCase().split('@');
    if ((!gmailOnly || domain === 'gmail.com') && email.length <= 254 && local.length <= 64 &&
        !email.includes('..') && !local.startsWith('.') && !local.endsWith('.')) {
      emails.add(`${local}@${domain}`);
    }
  }
  return [...emails];
}
