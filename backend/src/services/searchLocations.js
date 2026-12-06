import { readFileSync } from 'node:fs';
import cities from 'all-the-cities';
import { countryCode } from './countryRegions.js';

const statesByCountry = new Map();
const citiesByCountry = new Map();
const localityAliases = [
  ['mumbai', 'bombay', 'greater mumbai'], ['bengaluru', 'bangalore'], ['kolkata', 'calcutta'],
  ['chennai', 'madras'], ['pune', 'poona'], ['gurugram', 'gurgaon'], ['moscow', 'moskva', 'москва'],
  ['delhi', 'new delhi', 'national capital territory of delhi']
];
const indiaStateAliases = { up: '36', 'u p': '36', delhi: '07', 'new delhi': '07', 'delhi ncr': '07', mp: '35' };
const locationKey = value => String(value || '').normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
  .match(/[\p{L}\p{N}]+/gu)?.join(' ') || '';
const cityLabel = city => city.name.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');

export const searchLocationOf = ({ country = '', state = '', city = '' } = {}) =>
  (country || state || city) ? { country, state, city } : undefined;

const adminFile = readFileSync(new URL('../data/geonames-admin1.tsv', import.meta.url), 'utf8');
for (const line of adminFile.trim().split(/\r?\n/)) {
  const [key, name, asciiName] = line.split('\t');
  const [country, code] = key.split('.');
  if (!statesByCountry.has(country)) statesByCountry.set(country, new Map());
  statesByCountry.get(country).set(code, { code, name, asciiName });
}
for (const city of cities) {
  if (!citiesByCountry.has(city.country)) citiesByCountry.set(city.country, []);
  citiesByCountry.get(city.country).push(city);
}
for (const records of citiesByCountry.values()) records.sort((a, b) => b.population - a.population || a.name.localeCompare(b.name));

function findState(code, name) {
  const states = statesByCountry.get(code);
  const key = locationKey(name);
  if (!key || !states) return undefined;
  const alias = code === 'IN' ? indiaStateAliases[key] : undefined;
  return states.get(alias || String(name).trim().toUpperCase()) || [...states.values()].find(state =>
    [state.name, state.asciiName].some(label => locationKey(label) === key));
}

export function matchSearchCity({ country, state, city }) {
  const code = countryCode(country?.trim() || '')?.toUpperCase();
  const locality = locationKey(city);
  if (!code || !locality) return null;
  const region = findState(code, state);
  if (state?.trim() && !region) return null;
  const records = citiesByCountry.get(code) || [];
  const localities = localityAliases.find(group => group.includes(locality)) || [locality];
  const matching = record => !region || record.adminCode === region.code;
  const match = records.find(record => matching(record) && locationKey(record.name) === locality) ||
    records.find(record => matching(record) && localities.includes(locationKey(record.name)));
  return match ? { match, code, localities } : null;
}

export function searchLocationOptions(country, state) {
  const code = countryCode(country?.trim() || '')?.toUpperCase();
  const region = findState(code, state);
  const records = state && !region ? [] : (citiesByCountry.get(code) || []);
  return {
    states: [...(statesByCountry.get(code)?.values() || [])].map(({ name }) => name).sort((a, b) => a.localeCompare(b)),
    cities: [...new Set(records.filter(city => !region || city.adminCode === region.code).slice(0, 250).map(cityLabel))]
      .sort((a, b) => a.localeCompare(b))
  };
}

function distance(origin, candidate) {
  const [originLon, originLat] = origin.loc.coordinates;
  const [lon, lat] = candidate.loc.coordinates;
  return Math.hypot((lon - originLon) * Math.cos(originLat * Math.PI / 180), lat - originLat);
}

export function planSearchLocations({ country = '', state = '', city = '' }, limit) {
  const code = countryCode(country.trim())?.toUpperCase();
  const records = citiesByCountry.get(code) || [];
  const states = statesByCountry.get(code) || new Map();
  const matched = matchSearchCity({ country, state, city })?.match;
  const region = findState(code, state) || states.get(matched?.adminCode);
  const start = { country, state: region?.name || state, city };
  if (!limit || !records.length) return [start];

  const candidates = records.filter(candidate => candidate.population >= 25_000 && states.has(candidate.adminCode) &&
    candidate.cityId !== matched?.cityId && locationKey(candidate.name) !== locationKey(city));
  const regionalCities = candidates.filter(candidate => candidate.adminCode === region?.code);
  const majorRegionalCities = regionalCities.filter(candidate => candidate.population >= 100_000);
  const sameState = majorRegionalCities.length >= 2 ? majorRegionalCities : regionalCities;
  if (matched) sameState.sort((a, b) => distance(matched, a) - distance(matched, b) || b.population - a.population);
  const alternatives = sameState.slice(0, 2);
  const otherStates = new Map();
  for (const candidate of candidates) {
    if (candidate.adminCode === region?.code) continue;
    const best = otherStates.get(candidate.adminCode);
    if (!best || (matched && candidate.population >= Math.max(100_000, best.population * 0.65) &&
        distance(matched, candidate) < distance(matched, best))) otherStates.set(candidate.adminCode, candidate);
  }
  const otherCities = [...otherStates.values()];
  if (matched) otherCities.sort((a, b) => distance(matched, a) - distance(matched, b) || b.population - a.population);
  alternatives.push(...otherCities);
  return [start, ...alternatives.slice(0, limit).map(candidate => ({
    country, state: states.get(candidate.adminCode).name, city: cityLabel(candidate)
  }))];
}
