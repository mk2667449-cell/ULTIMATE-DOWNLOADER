import { AppError } from '../utils/errors.ts';

const MAX_URL_LENGTH = 2048;
const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.localdomain', '.lan', '.intranet', '.corp', '.home.arpa', '.test', '.invalid'];
const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/** Query parameters that are required to identify content on some platforms; everything else is dropped. */
const KEEP_PARAMS = new Set(['v', 'id', 'story_fbid', 'fbid', 'list']);
const USER_AGENT = 'Mozilla/5.0 (compatible; UltimateDownloaderBot/1.0)';

export function isIpLiteral(host: string): boolean {
  return host.startsWith('[') || host.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^[\d.]+$/.test(host);
}

/**
 * Throws AppError('UNSAFE_URL') unless the URL is an https URL to a public-looking hostname.
 * Rejected: other schemes, credentials, non-443 ports, IP literals (incl. decimal/hex/octal forms,
 * which the URL parser normalizes), single-label and internal-looking names.
 */
export function assertSafeUrl(raw: string | URL): URL {
  let url: URL;
  try {
    if (typeof raw === 'string') {
      if (raw.length > MAX_URL_LENGTH) throw new AppError('UNSAFE_URL', 'url too long');
      url = new URL(raw);
    } else {
      url = raw;
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('INVALID_URL', 'unparseable url');
  }
  if (url.href.length > MAX_URL_LENGTH) throw new AppError('UNSAFE_URL', 'url too long');
  if (url.protocol !== 'https:') throw new AppError('UNSAFE_URL', `scheme not allowed: ${url.protocol}`);
  if (url.username || url.password) throw new AppError('UNSAFE_URL', 'credentials in url');
  if (url.port !== '' && url.port !== '443') throw new AppError('UNSAFE_URL', 'port not allowed');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || isIpLiteral(host)) throw new AppError('UNSAFE_URL', 'ip literal not allowed');
  if (!host.includes('.') || !HOST_PATTERN.test(host)) throw new AppError('UNSAFE_URL', 'hostname not allowed');
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) throw new AppError('UNSAFE_URL', 'internal hostname');
  if (/^\d+$/.test(host.split('.').pop() ?? '')) throw new AppError('UNSAFE_URL', 'numeric tld');
  return url;
}

/** Normalizes a user supplied string into a URL object (adds https:// when the scheme is missing). */
export function parseUserUrl(raw: string): URL {
  const trimmed = raw.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new AppError('INVALID_URL', 'unparseable url');
  }
  if (url.protocol === 'http:') url.protocol = 'https:'; // social platforms are https-only
  return assertSafeUrl(url);
}

/** Extracts the first URL-looking token from free text. */
export function extractFirstUrl(text: string): string | null {
  const withScheme = text.match(/https?:\/\/[^\s<>"'«»]+/i);
  const bare = text.match(/(?:^|[\s(])((?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'«»]*)/i);
  const found = withScheme?.[0] ?? bare?.[1] ?? null;
  if (!found) return null;
  return found.replace(/[.,;:!?)\]}،؛]+$/u, '');
}

/** Produces a URL safe to store in logs/DB: no credentials, fragment or tracking parameters. */
export function sanitizeUrl(input: string | URL): string {
  let url: URL;
  try {
    url = typeof input === 'string' ? new URL(input) : new URL(input.href);
  } catch {
    return '[invalid-url]';
  }
  const keep = new URLSearchParams();
  for (const [k, v] of url.searchParams) if (KEEP_PARAMS.has(k)) keep.append(k, v);
  const qs = keep.toString();
  return `${url.protocol}//${url.hostname}${url.pathname}${qs ? `?${qs}` : ''}`;
}

/**
 * Follows redirects manually (max `maxHops`), validating every hop: https only, public hostname,
 * and the hostname must be accepted by `isAllowedHost` (i.e. belong to a known platform).
 */
export async function expandRedirects(
  start: URL,
  fetchImpl: typeof fetch,
  isAllowedHost: (host: string) => boolean,
  options: { maxHops?: number; timeoutMs?: number; isFinal?: (url: URL) => boolean } = {},
): Promise<URL> {
  const maxHops = options.maxHops ?? 4;
  const timeoutMs = options.timeoutMs ?? 8000;
  let current = assertSafeUrl(start);
  for (let hop = 0; hop <= maxHops; hop++) {
    if (!isAllowedHost(current.hostname.toLowerCase())) throw new AppError('UNSAFE_URL', 'redirect to a disallowed host');
    let res: Response;
    try {
      res = await fetchImpl(current.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new AppError('RESOLVER_TIMEOUT', 'redirect fetch failed', { cause: e, retryable: true });
    }
    void res.body?.cancel().catch(() => undefined);
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new AppError('INVALID_URL', 'bad redirect location');
      }
      current = assertSafeUrl(next);
      // Stop as soon as we reached a real content URL: no need to fetch the final page.
      if (options.isFinal?.(current) && isAllowedHost(current.hostname.toLowerCase())) return current;
      continue;
    }
    return current;
  }
  throw new AppError('UNSAFE_URL', 'too many redirects');
}

/** Reads a response body as text but aborts if it exceeds `maxBytes`. */
export async function readTextLimited(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new AppError('RESOLVER_FAILED', 'response too large');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_FAILED', 'response too large');
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/**
 * Downloads a (public, https) media URL into memory, aborting beyond `maxBytes`.
 * Redirects are followed manually and each hop is validated.
 */
export async function fetchBounded(url: string, maxBytes: number, fetchImpl: typeof fetch, timeoutMs = 60_000): Promise<Blob> {
  let current = assertSafeUrl(url);
  for (let hop = 0; hop <= 3; hop++) {
    let res: Response;
    try {
      const host = current.hostname.toLowerCase();
      const isTikTokCdn = host === 'tiktok.com' || host.endsWith('.tiktok.com') || host.endsWith('.tiktokcdn.com') || host.includes('tiktokcdn-') || host.endsWith('.tiktokv.com') || host.endsWith('.byteoversea.com');
      const headers: Record<string, string> = {
        'User-Agent': isTikTokCdn
          ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
          : USER_AGENT,
        Accept: '*/*',
        ...(isTikTokCdn ? { Referer: 'https://www.tiktok.com/', Origin: 'https://www.tiktok.com' } : {}),
      };
      res = await fetchImpl(current.href, {
        redirect: 'manual',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new AppError('SEND_FAILED', 'media fetch failed', { cause: e, retryable: true });
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      void res.body?.cancel().catch(() => undefined);
      current = assertSafeUrl(new URL(location, current));
      continue;
    }
    if (!res.ok || !res.body) throw new AppError('SEND_FAILED', `media fetch status ${res.status}`);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) {
      void res.body.cancel().catch(() => undefined);
      throw new AppError('FILE_TOO_LARGE', 'declared size exceeds limit');
    }
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppError('FILE_TOO_LARGE', 'stream exceeded limit');
      }
      parts.push(value);
    }
    return new Blob(parts as BlobPart[], { type: res.headers.get('content-type') ?? 'application/octet-stream' });
  }
  throw new AppError('UNSAFE_URL', 'too many redirects');
}
