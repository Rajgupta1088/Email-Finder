import axios from 'axios';
import dns from 'node:dns/promises';
import net from 'node:net';

function isPublicIpv4(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(value => value < 0 || value > 255)) return false;
  const [a, b, c] = octets;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113));
}

function isPublicIp(address) {
  const family = net.isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith('::ffff:')) return isPublicIpv4(normalized.slice(7));
    const firstHextet = Number.parseInt(normalized.split(':')[0], 16);
    const secondHextet = Number.parseInt(normalized.split(':')[1] || '0', 16);
    return firstHextet >= 0x2000 && firstHextet <= 0x3fff &&
      !(firstHextet === 0x2001 && secondHextet <= 0x01ff) &&
      !normalized.startsWith('2001:db8:') &&
      firstHextet !== 0x2002 && firstHextet !== 0x3fff;
  }
  return false;
}

export async function resolvePublicUrl(rawUrl, { preferIpv4 = false } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Only public HTTP(S) URLs are allowed');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new Error('Private or local destinations are not allowed');
  }
  const literalFamily = net.isIP(hostname);
  const records = literalFamily ? [{ address: hostname, family: literalFamily }] : await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records.length || records.some(record => !isPublicIp(record.address))) {
    throw new Error('Private or local destinations are not allowed');
  }
  const record = (preferIpv4 && records.find(entry => entry.family === 4)) || records[0];
  return { url, address: record.address, family: record.family };
}

export async function safeGet(rawUrl, { timeoutMs, maxBytes, maxRedirects = 0, headers = {}, validateRedirect, signal, binary = false }) {
  let current = rawUrl;
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const { url, address, family } = await resolvePublicUrl(current);
    try {
      const response = await axios.get(url.href, {
        timeout: timeoutMs,
        maxRedirects: 0,
        maxContentLength: maxBytes,
        maxBodyLength: maxBytes,
        responseType: binary ? 'arraybuffer' : 'text',
        signal,
        validateStatus: status => status >= 200 && status < 400,
        headers: { 'User-Agent': 'AppLogixEmailFinder/1.0 (+public contact discovery)', ...headers },
        proxy: false,
        lookup: (_hostname, _options, callback) => callback(null, address, family)
      });
      if (response.status >= 300 && response.status < 400 && response.headers.location) {
        if (redirects === maxRedirects) throw new Error('Too many redirects');
        const nextUrl = new URL(response.headers.location, url).href;
        if (validateRedirect) await validateRedirect(nextUrl);
        current = nextUrl;
        continue;
      }
      return { ...response, finalUrl: url.href };
    } catch (error) {
      if (error.response?.status >= 300 && error.response.status < 400) {
        const location = error.response.headers.location;
        if (!location || redirects === maxRedirects) throw new Error('Too many redirects');
        const nextUrl = new URL(location, url).href;
        if (validateRedirect) await validateRedirect(nextUrl);
        current = nextUrl;
        continue;
      }
      throw error;
    }
  }
  throw new Error('Too many redirects');
}
