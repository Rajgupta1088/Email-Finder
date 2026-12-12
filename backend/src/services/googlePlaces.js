import axios from 'axios';
import { config } from '../config.js';
import { createSearchTransport, SearchProviderError } from './searchProviders.js';

const endpoint = 'https://places.googleapis.com/v1/places:searchText';
const fieldMask = 'places.id,places.displayName,places.formattedAddress,places.websiteUri,places.attributions,nextPageToken';

function externalUrl(raw) {
  const url = typeof raw === 'string' ? URL.parse(raw) : null;
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
}

export async function searchGooglePlaces({ query, pageToken }, { settings = config, http = axios, signal, ...runtime } = {}) {
  const apiKey = settings.googlePlacesApiKey || settings.googleSearchApiKey;
  if (!apiKey) {
    throw new SearchProviderError('PROVIDER_AUTH',
      'Add a key enabled for Places API (New) as GOOGLE_PLACES_API_KEY in .env and restart the app.');
  }

  const requestBody = { textQuery: query, pageSize: 20, ...(pageToken ? { pageToken } : {}) };
  const timeout = AbortSignal.timeout(settings.searchTimeoutMs * 2);
  const request = createSearchTransport({ ...settings, searchProvider: 'Google Places' }, {
    ...runtime,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    request: (url, options) => http.post(url, requestBody, options)
  });

  let data;
  try {
    data = await request(endpoint, { headers: { 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': fieldMask } });
  } catch (error) {
    if (error.code === 'PROVIDER_AUTH') {
      throw new SearchProviderError('PROVIDER_AUTH',
        'Google Places denied access. Check that Places API (New) is enabled, billing is active, and the API key allows Places API (New).');
    }
    if (error.code === 'UNSUPPORTED_QUERY' && pageToken) {
      throw new SearchProviderError('UNSUPPORTED_QUERY', 'Google Places rejected the page token. Start the search again.');
    }
    throw error;
  }

  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      (data.places !== undefined && !Array.isArray(data.places))) {
    throw new SearchProviderError('PROVIDER_RESPONSE', 'Google Places returned an unexpected response.');
  }
  return {
    places: (data.places || []).filter(place => typeof place?.id === 'string').map(place => ({
      id: place.id, name: place.displayName?.text || '', address: place.formattedAddress || '',
      websiteUrl: externalUrl(place.websiteUri),
      attributions: Array.isArray(place.attributions) ? place.attributions.filter(item => typeof item?.provider === 'string')
        .map(item => ({ name: item.provider, url: externalUrl(item.providerUri) })) : []
    })),
    nextPageToken: typeof data.nextPageToken === 'string' ? data.nextPageToken : null
  };
}
