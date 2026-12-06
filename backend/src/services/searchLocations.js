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

  const otherStates = new Map();
  const regionalCities = [];
  const seen = new Set();
  const cityKeys = localityAliases.find(group => group.includes(locationKey(city))) || [locationKey(city)];
  for (const candidate of records) {
    const name = locationKey(candidate.name);
    const key = `${candidate.adminCode}:${name}`;
    if (!states.has(candidate.adminCode) || seen.has(key) || candidate.cityId === matched?.cityId ||
        (candidate.adminCode === region?.code && cityKeys.includes(name))) continue;
    seen.add(key);
    if (candidate.adminCode === region?.code) {
      regionalCities.push(candidate);
    } else {
      if (!otherStates.has(candidate.adminCode)) otherStates.set(candidate.adminCode, []);
      otherStates.get(candidate.adminCode).push(candidate);
    }
  }
  const majorRegionalCities = regionalCities.filter(candidate => candidate.population >= 100_000);
  const origin = matched || regionalCities[0];
  const byDistance = (a, b) => distance(origin, a) - distance(origin, b) || b.population - a.population;
  const sameState = (majorRegionalCities.length >= 2 ? majorRegionalCities : [...regionalCities]);
  if (matched) sameState.sort(byDistance);
  const localLimit = Math.min(2, limit - Number(otherStates.size > 0));
  const alternatives = sameState.slice(0, localLimit);

  const nearbyStates = [...otherStates.values()];
  if (origin) {
    for (const candidates of nearbyStates) {
      const populationThreshold = Math.max(100_000, candidates[0].population * 0.65);
      const majorCities = candidates.filter(candidate => candidate.population >= populationThreshold).sort(byDistance);
      const closest = majorCities[0];
      if (closest && candidates[0] !== closest) {
        candidates.splice(candidates.indexOf(closest), 1);
        candidates.unshift(closest);
      }
    }
    nearbyStates.sort((a, b) => byDistance(a[0], b[0]));
  }
  const additionalRegionalCities = regionalCities.filter(candidate => !alternatives.includes(candidate));
  for (let index = 0; alternatives.length < limit; index += 1) {
    const nextCities = nearbyStates.map(candidates => candidates[index]).filter(Boolean);
    if (index > 0 || !nearbyStates.length) {
      const city = additionalRegionalCities[index - Number(nearbyStates.length > 0)];
      if (city) nextCities.push(city);
    }
    if (!nextCities.length) break;
    alternatives.push(...nextCities.slice(0, limit - alternatives.length));
  }
  return [start, ...alternatives.map(candidate => ({
    country, state: states.get(candidate.adminCode).name, city: cityLabel(candidate)
  }))];
}
