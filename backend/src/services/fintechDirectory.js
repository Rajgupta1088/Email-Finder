import * as cheerio from 'cheerio';
import { config } from '../config.js';
import { countryCode } from './countryRegions.js';
import { fetchPublicPage } from './crawlerService.js';
import { isEmailDomain } from './searchFormula.js';

const membershipPage = 'https://faceofindia.org/membership/';
const fintechCategory = /^(?:fin[ -]?tech|financial technology)(?:\s+(?:companies|startups|firms|providers|services))?$/i;

export function fintechDirectorySupports({ category = '', country = '', city = '', state = '' }) {
  return !city.trim() && !state.trim() && countryCode(country.trim()) === 'in' && fintechCategory.test(category.trim());
}

function websiteColumn(html) {
  const $ = cheerio.load(html);
  for (const table of $('table').toArray()) {
    const rows = $(table).find('tr').toArray();
    let column = -1;
    const websites = new Map();
    for (const row of rows) {
      const cells = $(row).children('td, th').toArray();
      if (column < 0) {
        column = cells.findIndex(cell => $(cell).text().trim().toLowerCase() === 'website');
        continue;
      }
      const value = $(cells[column]).text().trim();
      if (!value || /\s/.test(value)) continue;
      const url = URL.parse(value.includes('://') ? value : `https://${value}`);
      if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port || !isEmailDomain(url.hostname)) continue;
      url.hash = '';
      const host = url.hostname.replace(/^www\./, '');
      if (!websites.has(host)) websites.set(host, { url: url.href, official: true });
    }
    if (column >= 0) return [...websites.values()];
  }
  throw new Error('The FACE member list did not contain a Website column.');
}

export async function findFintechWebsites(input, { settings = config, signal, fetchPage = fetchPublicPage } = {}) {
  if (!fintechDirectorySupports(input)) return [];
  const options = { signal, timeoutMs: settings.searchTimeoutMs, maxBytes: 2_000_000 };
  const membership = await fetchPage(membershipPage, {
    ...options, allowUrl: url => new URL(url).origin === new URL(membershipPage).origin
  });
  if (!membership) throw new Error('The FACE membership page is unavailable to the crawler.');
  const $ = cheerio.load(membership.data);
  const link = $('a[href]').filter((_, node) => /^view all members$/i.test($(node).text().trim())).first().attr('href');
  const sheet = link && URL.parse(link, membershipPage);
  if (!sheet || sheet.origin !== 'https://docs.google.com' || sheet.username || sheet.password ||
      !/^\/spreadsheets\/d\/[\w-]+\/edit$/.test(sheet.pathname)) {
    throw new Error('The FACE membership page did not link to its public member list.');
  }
  const list = await fetchPage(sheet.href, {
    ...options, allowUrl: url => new URL(url).origin === sheet.origin && new URL(url).pathname === sheet.pathname
  });
  if (!list) throw new Error('The FACE member list is unavailable to the crawler.');
  return websiteColumn(list.data).slice(0, settings.searchMaxResults);
}
