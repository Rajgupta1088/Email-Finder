export const googlePermission = { origins: ['https://www.google.com/*'] };

// The functions below run in the selected tab. Keep them independent of extension state.
export function captureGooglePage(textLimit) {
  const url = new URL(location.href);
  const query = url.searchParams.get('q')?.trim();
  const google = url.origin === 'https://www.google.com';
  if (google && url.pathname.startsWith('/sorry')) {
    return { issue: 'Google requires a check before capture can continue.', needsGoogleCheck: true };
  }
  if (!google || url.pathname !== '/search' || !query || query.length > 500) {
    return { issue: 'Open a Google Search results page from Email Finder.' };
  }
  const start = Number(url.searchParams.get('start')) || 0;
  const results = document.querySelector('#search') || document.querySelector('#rso');
  const text = results?.innerText.trim();
  if (!text) {
    const notice = document.querySelector('#topstuff')?.innerText || '';
    if (results || /did not match any documents|no results found|aren.t any results/i.test(notice)) return { query, start, text: '' };
    return { issue: 'No result text was available on this page.' };
  }

  const links = new Set();
  for (const heading of results.querySelectorAll('a h3')) {
    const target = new URL(heading.closest('a').href, url);
    if (!['https:', 'http:'].includes(target.protocol) || (target.origin === url.origin && target.pathname !== '/url')) continue;
    links.add(target.href);
    if (links.size === 50) break;
  }

  const next = document.querySelector('a#pnnext[href], a[rel="next"][href]');
  const nextUrl = next && URL.parse(next.href);
  const nextStart = Number(nextUrl?.searchParams.get('start'));
  const nextPage = nextUrl?.origin === url.origin && nextUrl.pathname === '/search' &&
    nextUrl.searchParams.get('q')?.trim() === query && Number.isSafeInteger(nextStart) && nextStart > start ?
    { url: nextUrl.href, start: nextStart } : null;

  return { query, start, nextPage,
    text: [text.slice(0, 15000), ...links].join('\n').slice(0, textLimit) };
}

export function readFinderQuery() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || location.pathname !== '/finder') return null;
  return document.querySelector('[data-chrome-capture-query]')?.value.trim() || null;
}

export function importIntoFinder(payload, expectedQuery) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || location.pathname !== '/finder' ||
      !document.querySelector('[data-chrome-capture]') || (expectedQuery &&
        document.querySelector('[data-chrome-capture-query]')?.value.trim() !== expectedQuery)) return false;
  window.postMessage({ type: 'email-finder.chrome-capture', ...payload }, location.origin);
  return true;
}
