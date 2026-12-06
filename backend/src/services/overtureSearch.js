import cities from 'all-the-cities';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { countryCode } from './countryRegions.js';
import { logger } from '../utils/logger.js';

const catalogOrigin = 'https://stac.overturemaps.org';
const assetOrigins = new Set([
  'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com',
  'https://overturemapswestus2.blob.core.windows.net'
]);
const placePath = /^\/release\/\d{4}-\d{2}-\d{2}\.\d+\/theme=places\/type=place\/[^/]+\.parquet$/;
const localityAliases = [
  ['mumbai', 'bombay', 'greater mumbai'], ['bengaluru', 'bangalore'], ['kolkata', 'calcutta'],
  ['chennai', 'madras'], ['pune', 'poona'], ['gurugram', 'gurgaon'], ['moscow', 'moskva', 'москва']
];
const categoryGroups = [
  ['logistics', 'freight', 'freight_forwarder', 'cargo', 'customs_broker', 'shipping', 'trucking'],
  ['dentist', 'dental', 'dentistry', 'orthodontist'],
  ['home_care', 'home_health', 'home_healthcare', 'in_home_care', 'home_nursing'],
  ['accounting', 'accountancy', 'accountant', 'bookkeeping'],
  ['software', 'software_development', 'information_technology']
];
const genericCategoryWords = new Set(['agency', 'agencies', 'business', 'businesses', 'company', 'companies',
  'firm', 'firms', 'provider', 'providers', 'service', 'services']);
const profileHosts = ['facebook.com', 'instagram.com', 'linkedin.com', 'google.com', 'goo.gl', 'g.co',
  'linktr.ee', 'twitter.com', 'x.com', 'youtube.com', 'whatsapp.com'];
const catalogTtlMs = 60 * 60 * 1000;
let catalogCache;

function normalize(value, separator = ' ') {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}]+/gu)?.join(separator) || '';
}

export function overtureLocation({ country, city }) {
  const code = countryCode(country?.trim() || '')?.toUpperCase();
  const locality = normalize(city || '');
  if (!code || !locality) return null;
  const localities = localityAliases.find(group => group.includes(locality)) || [locality];
  let match;
  for (const candidate of cities) {
    if (candidate.country === code && localities.includes(normalize(candidate.name)) &&
        (!match || candidate.population > match.population)) match = candidate;
  }
  if (!match) return null;
  const [longitude, latitude] = match.loc.coordinates;
  const radiusKm = Math.min(70, Math.max(20, Math.sqrt(match.population) / 85));
  const latitudeDelta = radiusKm / 110;
  const longitudeDelta = Math.min(180, latitudeDelta / Math.cos(latitude * Math.PI / 180));
  return { code, localities, bbox: [longitude - longitudeDelta, latitude - latitudeDelta,
    longitude + longitudeDelta, latitude + latitudeDelta] };
}

export function overtureCategoryPatterns(category) {
  const tokens = normalize(category, '_').split('_').filter(token => token && !genericCategoryWords.has(token));
  const phrase = tokens.join('_');
  const singular = phrase.endsWith('ss') ? phrase : phrase.replace(/s$/, '');
  if (!phrase) return [];
  const group = categoryGroups.find(terms => terms.some(term => term === phrase || term === singular));
  return [...new Set([phrase, singular, ...(group || [])])];
}

async function catalogJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!response.ok) throw new Error(`The Overture catalog returned HTTP ${response.status}.`);
  return response.json();
}

async function loadCatalog() {
  const { latest } = await catalogJson(`${catalogOrigin}/catalog.json`);
  if (typeof latest !== 'string' || !/^\d{4}-\d{2}-\d{2}\.\d+$/.test(latest)) {
    throw new Error('The Overture catalog did not provide a valid release.');
  }
  const itemPrefix = `${catalogOrigin}/${latest}/places/place/`;
  const collection = await catalogJson(`${itemPrefix}collection.json`);
  const links = collection.links.filter(link => link.rel === 'item' && link.href.startsWith(itemPrefix) &&
    /^\d+\/\d+\.json$/.test(link.href.slice(itemPrefix.length)));
  const files = [];
  for (let index = 0; index < links.length; index += 8) {
    const items = await Promise.all(links.slice(index, index + 8).map(({ href }) => catalogJson(href)));
    for (const item of items) {
      const url = URL.parse(item.assets?.aws?.href || item.assets?.azure?.href || '');
      if (url && assetOrigins.has(url.origin) && !url.username && !url.password && !url.search &&
          placePath.test(url.pathname) && url.pathname.startsWith(`/release/${latest}/`) &&
          item.bbox?.length === 4 && item.bbox.every(Number.isFinite)) {
        files.push({ url: url.href, bbox: item.bbox });
      }
    }
  }
  if (!files.length) throw new Error('The Overture catalog does not contain Places files.');
  return files;
}

function catalogFiles() {
  if (!catalogCache || catalogCache.expires <= Date.now()) {
    const current = { expires: Date.now() + catalogTtlMs };
    current.files = loadCatalog().catch(error => {
      if (catalogCache === current) catalogCache = undefined;
      throw error;
    });
    catalogCache = current;
  }
  return catalogCache.files;
}

function untilAborted(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function betweenBounds(x, y, [west, south, east, north]) {
  return x >= west && x <= east && y >= south && y <= north;
}

export function overtureWebsites(rows, { bbox, code, localities }, patterns, limit) {
  const category = new RegExp(`(^|_)(${patterns.join('|')})(_|$)`, 'u');
  const matches = rows.filter(row => row.websites?.length && row.operating_status !== 'permanently_closed' &&
    betweenBounds(row.bbox?.xmin, row.bbox?.ymin, bbox) &&
    row.addresses?.some(address => address?.country === code && localities.includes(normalize(address.locality || ''))) &&
    [row.taxonomy?.primary, row.basic_category, ...(row.taxonomy?.alternates || []), ...(row.taxonomy?.hierarchy || [])]
      .some(label => label && category.test(label)));
  matches.sort((first, second) => (second.confidence ?? -1) - (first.confidence ?? -1));
  const candidates = new Map();
  for (const { websites } of matches) {
    for (const website of websites) {
      const url = typeof website === 'string' && URL.parse(website.trim());
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) continue;
      const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
      if (profileHosts.some(domain => host === domain || host.endsWith(`.${domain}`)) || candidates.has(host)) continue;
      url.hash = '';
      candidates.set(host, { url: url.href, official: true });
      if (candidates.size >= limit) return [...candidates.values()];
    }
  }
  return [...candidates.values()];
}

function overlaps([west, south, east, north], bbox) {
  return bbox[0] <= east && bbox[2] >= west && bbox[1] <= north && bbox[3] >= south;
}

function placeRanges(metadata, [west, south, east, north]) {
  const ranges = [];
  let rowStart = 0;
  for (const group of metadata.row_groups) {
    const rowEnd = rowStart + Number(group.num_rows);
    const stats = name => group.columns.find(({ meta_data: column }) =>
      column?.path_in_schema.join('.') === `bbox.${name}`)?.meta_data.statistics || {};
    const { min_value: xMin, max_value: xMax } = stats('xmin');
    const { min_value: yMin, max_value: yMax } = stats('ymin');
    if (!(xMin > east || xMax < west || yMin > north || yMax < south)) ranges.push({ rowStart, rowEnd });
    rowStart = rowEnd;
  }
  return ranges;
}

async function readPlaces(url, location, patterns, limit, signal) {
  const file = await asyncBufferFromUrl({ url, requestInit: { signal, redirect: 'error' }, fetch: async (input, options) => {
    const response = await fetch(input, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
    if (new Headers(options.headers).has('Range') && response.status !== 206) {
      await response.body?.cancel();
      throw new Error(`Overture storage did not return a partial response (${response.status}).`);
    }
    return response;
  } });
  const metadata = await parquetMetadataAsync(file, { geoparquet: false });
  const ranges = placeRanges(metadata, location.bbox);
  const columns = ['websites', 'bbox', 'addresses', 'operating_status', 'confidence', 'taxonomy', 'basic_category'];
  const candidates = new Map();
  for (let index = 0; index < ranges.length; index += 3) {
    signal.throwIfAborted();
    const pages = await Promise.all(ranges.slice(index, index + 3).map(range =>
      parquetReadObjects({ file, metadata, columns, compressors, ...range })));
    for (const entry of overtureWebsites(pages.flat(), location, patterns, limit)) {
      const host = new URL(entry.url).hostname.replace(/^www\./, '').replace(/\.$/, '');
      if (!candidates.has(host)) candidates.set(host, entry);
      if (candidates.size >= limit) return [...candidates.values()];
    }
  }
  return [...candidates.values()];
}

export async function findOvertureWebsites(input, location, { settings, signal }) {
  const patterns = overtureCategoryPatterns(input.category);
  if (!patterns.length) return [];
  const timeout = AbortSignal.timeout(settings.overtureTimeoutMs);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const catalog = await untilAborted(catalogFiles(), deadline);
  const files = catalog.filter(file => overlaps(location.bbox, file.bbox)).map(file => file.url);
  if (!files.length) return [];
  const results = await Promise.allSettled(files.map(url => readPlaces(url, location, patterns, settings.searchMaxResults, deadline)));
  const errors = results.filter(result => result.status === 'rejected');
  const candidates = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  if (errors.length && !candidates.length) throw errors[0].reason;
  if (errors.length) logger.warn({ missingFiles: errors.length }, 'Overture Places lookup used part of the available data');
  const unique = new Map(candidates.map(entry => [new URL(entry.url).hostname.replace(/^www\./, ''), entry]));
  return [...unique.values()].slice(0, settings.searchMaxResults);
}
