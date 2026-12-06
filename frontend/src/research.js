const emailPattern = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/gi;
const absoluteUrlPattern = /https?:\/\/[^\s<>"'`“”]+/gi;
const websitePattern = /https?:\/\/[^\s<>"'`“”]+|(?<![\w@.:/+-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?=[:/?#\s.,;!)\]>"'“”]|$)(?:[/?#][^\s<>"'`“”]*)?/gi;
const googleHost = /^(?:(?:www|maps)\.)?google\.[a-z.]+$|^(?:g\.co|(?:maps\.app\.)?goo\.gl)$/i;
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;
const fileSuffix = /\.(?:pdf|png|jpg|jpeg|gif|svg|webp|html?|txt|csv|docx?|zip|js|css|json)$/i;

export const researchPasteLimit = 200_000;

export function buildResearchFormula({ category, city, country }) {
  if (!category?.trim()) return '';
  const terms = [category, city, country].map(value => value?.replace(/["“”]/g, '').trim()).filter(Boolean);
  return terms.length ? `${terms.map(term => `"${term}"`).join(' ')} contact` : '';
}

export function googleResearchUrl(formula) {
  const query = formula.trim();
  if (!query) return undefined;
  return `https://www.google.com/search?${new URLSearchParams({ q: query })}`;
}

function trimUrlPunctuation(value) {
  const url = value.replace(/[.,;!?]+$/, '');
  const ending = url.match(/[)\]}]+$/)?.[0];
  if (!ending) return url;
  const openers = { ')': '(', ']': '[', '}': '{' };
  const excess = Object.fromEntries([...new Set(ending)].map(closer =>
    [closer, url.split(closer).length - url.split(openers[closer]).length]));
  let end = url.length;
  while (excess[url[end - 1]] > 0) {
    excess[url[end - 1]] -= 1;
    end -= 1;
  }
  return url.slice(0, end);
}

function websiteFromText(value, allowGoogleRedirect = true) {
  const input = trimUrlPunctuation(value);
  const explicitProtocol = /^https?:\/\//i.test(input);
  let url;
  try { url = new URL(explicitProtocol ? input : `https://${input}`); } catch { return null; }
  const hostname = url.hostname.replace(/\.$/, '').toLowerCase();
  if (url.username || url.password || url.port || !domainPattern.test(hostname) || /\.(?:local|localhost|internal)$/.test(hostname)) return null;
  if (googleHost.test(hostname)) {
    const destination = url.searchParams.get('url') || url.searchParams.get('q');
    return allowGoogleRedirect && url.pathname === '/url' && /^https?:\/\//i.test(destination || '')
      ? websiteFromText(destination, false) : null;
  }
  if ((!explicitProtocol && fileSuffix.test(hostname)) || url.href.length > 500) return null;
  url.hostname = hostname;
  url.hash = '';
  return url.href;
}

export function extractResearchText(text) {
  const emails = new Set();
  const websites = new Set();
  for (const [email] of text.replace(absoluteUrlPattern, ' ').matchAll(emailPattern)) {
    const [local] = email.split('@');
    if (email.length <= 254 && local.length <= 64 && !email.includes('..') && !local.startsWith('.') && !local.endsWith('.')) {
      emails.add(email.toLowerCase());
    }
  }
  for (const [input] of text.matchAll(websitePattern)) {
    const website = websiteFromText(input);
    if (website) websites.add(website);
  }
  return { emails: [...emails], websites: [...websites] };
}

export function researchEmailCsv(emails) {
  return ['email', ...emails.map(email => `"${/^[=+\-@]/.test(email) ? "'" : ''}${email.replaceAll('"', '""')}"`)].join('\r\n');
}
