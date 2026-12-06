import * as cheerio from 'cheerio';
import { fetchPublicPage } from './crawlerService.js';
import { config } from '../config.js';

const freightCategory = /^(?:logistics(?: companies| services| providers)?|freight(?: forward(?:ing|ers?)| companies)?|cargo(?: companies| services)?|shipping(?: companies| services)?|trucking(?: companies| services)?|haulage|customs brok(?:ers?|erage))$/i;
const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const countryCodes = new Map([['usa', 'US'], ['u.s.a.', 'US'], ['uk', 'GB'], ['u.k.', 'GB']]);
const directoryRequests = new Map();

for (let first = 65; first <= 90; first += 1) {
  for (let second = 65; second <= 90; second += 1) {
    const code = String.fromCharCode(first, second);
    const name = regions.of(code);
    if (name) {
      countryCodes.set(name.toLowerCase(), code);
      countryCodes.set(code.toLowerCase(), code);
    }
  }
}

const words = text => new Set(text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{M}\p{N}]+/gu) || []);

async function loadMembers(code) {
  const url = `https://fiata.org/directory/${code.toLowerCase()}/`;
  let response;
  try {
    response = await fetchPublicPage(url, { maxBytes: 12_000_000, timeoutMs: config.searchTimeoutMs });
  } catch (error) {
    if (error.response?.status === 404) return [];
    throw error;
  }
  if (!response) throw new Error('The FIATA directory is unavailable to the crawler');
  const $ = cheerio.load(response.data);
  return $('li a').filter((_, link) => $(link).text().trim() === 'Website').map((_, link) => {
    const website = URL.parse($(link).attr('href'), url);
    if (!website || website.hostname === 'fiata.org' || !['https:', 'http:'].includes(website.protocol)) return null;
    const card = $(link).closest('li');
    return { url: website.href, location: words(card.find('p, address').text()) };
  }).get();
}

export function freightDirectorySupports({ category, country }) {
  return countryCodes.has(country?.trim().toLowerCase()) && freightCategory.test(category?.trim());
}

export async function findFreightWebsites(input) {
  if (!freightDirectorySupports(input)) return [];
  const { country, city = '', state = '' } = input;
  const code = countryCodes.get(country.trim().toLowerCase());
  const current = directoryRequests.get(code);
  if (!current || current.expiresAt <= Date.now()) {
    const members = loadMembers(code).catch(error => {
      directoryRequests.delete(code);
      throw error;
    });
    directoryRequests.set(code, { members, expiresAt: Date.now() + 60 * 60 * 1000 });
  }
  const members = await directoryRequests.get(code).members;
  const location = [...words(city || state)];
  return members.filter(member => location.every(word => member.location.has(word))).map(({ url }) => ({ url, official: true }));
}
