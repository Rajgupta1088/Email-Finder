import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Pbf from 'pbf';

const require = createRequire(import.meta.url);
const cache = new Map();
let index;

// all-the-cities 3.1.0 encodes coordinates as deltas across consecutive records.
// Save the starting coordinates of each country run so it can be decoded independently.
function readField(tag, record, reader) {
  if (tag === 10) record.lon += reader.readSVarint();
  else if (tag === 11) record.lat += reader.readSVarint();
  else if (record.indexing) {
    if (tag === 3) record.country = reader.readString();
  } else if (tag === 1) record.cityId = reader.readSVarint();
  else if (tag === 2) record.name = reader.readString();
  else if (tag === 8) record.adminCode = reader.readString();
  else if (tag === 9) record.population = reader.readVarint();
}

function buildIndex() {
  const bytes = readFileSync(require.resolve('all-the-cities/cities.pbf'));
  const reader = new Pbf(bytes);
  const runs = new Map();
  const cursor = { indexing: true, lon: 0, lat: 0 };
  let run;
  while (reader.pos < reader.length) {
    const start = reader.pos;
    const { lon, lat, country } = cursor;
    reader.readMessage(readField, cursor);
    if (!run || country !== cursor.country) {
      run = { start, lon, lat };
      if (!runs.has(cursor.country)) runs.set(cursor.country, []);
      runs.get(cursor.country).push(run);
    }
    run.end = reader.pos;
  }
  return { bytes, runs };
}

export function countryCities(code) {
  if (!code) return [];
  if (cache.has(code)) {
    const records = cache.get(code);
    cache.delete(code);
    cache.set(code, records);
    return records;
  }
  index ??= buildIndex();
  const reader = new Pbf(index.bytes);
  const records = [];
  for (const run of index.runs.get(code) || []) {
    reader.pos = run.start;
    let { lon, lat } = run;
    while (reader.pos < run.end) {
      const city = reader.readMessage(readField, { lon, lat, adminCode: '', population: 0 });
      lon = city.lon;
      lat = city.lat;
      records.push({ cityId: city.cityId, name: city.name, adminCode: city.adminCode,
        population: city.population, loc: { coordinates: [lon / 1e5, lat / 1e5] } });
    }
  }
  records.sort((a, b) => b.population - a.population || a.name.localeCompare(b.name));
  if (cache.size >= 3) cache.delete(cache.keys().next().value);
  cache.set(code, records);
  return records;
}
