import axios from 'axios';
import { resolvePublicUrl } from './publicUrl.js';

export { resolvePublicUrl } from './publicUrl.js';

export async function safeGet(rawUrl, { timeoutMs, maxBytes, maxRedirects = 0, headers = {}, validateRedirect, signal, binary = false }) {
  let current = rawUrl;
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    signal?.throwIfAborted();
    const { url, address, family } = await resolvePublicUrl(current);
    signal?.throwIfAborted();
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
