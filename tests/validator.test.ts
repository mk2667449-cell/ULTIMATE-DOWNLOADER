import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertSafeUrl,
  expandRedirects,
  extractFirstUrl,
  fetchBounded,
  parseUserUrl,
  readTextLimited,
  sanitizeUrl,
} from '../src/downloader/validator.ts';
import { createDefaultRegistry } from '../src/downloader/providers/index.ts';
import { AppError } from '../src/utils/errors.ts';

const registry = createDefaultRegistry();
const allowed = (h: string): boolean => registry.isKnownHost(h);

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
}

describe('SSRF protection: assertSafeUrl', () => {
  const blocked = [
    'http://youtube.com/watch',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'gopher://example.com/',
    'https://localhost/',
    'https://localhost.localdomain/',
    'https://127.0.0.1/',
    'https://127.1/',
    'https://2130706433/', // decimal form of 127.0.0.1
    'https://0x7f000001/', // hex form
    'https://0177.0.0.1/', // octal form
    'https://10.0.0.5/',
    'https://192.168.1.1/',
    'https://172.16.0.1/',
    'https://169.254.169.254/latest/meta-data/', // cloud metadata
    'https://[::1]/',
    'https://[fd00::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://metadata.google.internal/',
    'https://printer.local/',
    'https://intranet/',
    'https://user:pass@example.com/',
    'https://example.com:8443/',
    'https://example.com:22/',
    'https://exa mple.com/',
    'https://-bad-.example.com/',
    `https://example.com/${'a'.repeat(2100)}`,
  ];
  for (const u of blocked) {
    it(`blocks ${u.slice(0, 60)}`, () => {
      const code = codeOf(() => assertSafeUrl(u));
      assert.ok(code === 'UNSAFE_URL' || code === 'INVALID_URL', `expected UNSAFE_URL/INVALID_URL, got ${code}`);
    });
  }
  const allowedUrls = ['https://www.tiktok.com/@u/video/1', 'https://cdn.example.com/a.mp4', 'https://example.com:443/x', 'https://xn--mgbaam7a8h.example/x'];
  for (const u of allowedUrls) it(`allows ${u}`, () => assert.equal(assertSafeUrl(u).protocol, 'https:'));

  it('parseUserUrl blocks internal targets even without a scheme', () => {
    assert.equal(codeOf(() => parseUserUrl('169.254.169.254/latest')), 'UNSAFE_URL');
    assert.equal(codeOf(() => parseUserUrl('localhost/admin')), 'UNSAFE_URL');
  });
});

describe('redirect handling', () => {
  const redirect = (to: string): Response => new Response(null, { status: 302, headers: { location: to } });

  it('follows a short link to the real content URL', async () => {
    const calls: string[] = [];
    const f: typeof fetch = async (input) => {
      calls.push(String(input));
      return String(input).includes('vm.tiktok.com') ? redirect('https://www.tiktok.com/@u/video/7234567890123456789?x=1') : new Response('ok');
    };
    const final = await expandRedirects(new URL('https://vm.tiktok.com/ZMabc/'), f, allowed);
    assert.equal(final.hostname, 'www.tiktok.com');
    assert.equal(calls.length, 2);
  });

  it('refuses redirects to hosts that are not a known platform', async () => {
    const f: typeof fetch = async () => redirect('https://evil.example/steal');
    await assert.rejects(expandRedirects(new URL('https://vm.tiktok.com/ZMabc/'), f, allowed), (e: unknown) => e instanceof AppError && e.code === 'UNSAFE_URL');
  });

  it('refuses redirects to internal addresses and non-https schemes', async () => {
    for (const target of ['https://169.254.169.254/', 'http://www.tiktok.com/x', 'https://localhost/', 'file:///etc/passwd']) {
      const f: typeof fetch = async () => redirect(target);
      await assert.rejects(expandRedirects(new URL('https://vm.tiktok.com/ZMabc/'), f, allowed), (e: unknown) => e instanceof AppError && ['UNSAFE_URL', 'INVALID_URL'].includes(e.code), target);
    }
  });

  it('stops redirect loops', async () => {
    const f: typeof fetch = async () => redirect('https://vm.tiktok.com/loop/');
    await assert.rejects(expandRedirects(new URL('https://vm.tiktok.com/ZMabc/'), f, allowed), (e: unknown) => e instanceof AppError && e.code === 'UNSAFE_URL');
  });

  it('maps network failures to a retryable error', async () => {
    const f: typeof fetch = async () => {
      throw new Error('network down');
    };
    await assert.rejects(expandRedirects(new URL('https://vm.tiktok.com/ZMabc/'), f, allowed), (e: unknown) => e instanceof AppError && e.code === 'RESOLVER_TIMEOUT');
  });
});

describe('bounded downloads', () => {
  it('returns the body when under the limit', async () => {
    const f: typeof fetch = async () => new Response(new Uint8Array(1000), { headers: { 'content-type': 'video/mp4' } });
    const blob = await fetchBounded('https://cdn.example.com/a.mp4', 5000, f);
    assert.equal(blob.size, 1000);
  });
  it('uses browser headers and TikTok referer for TikTok CDN media', async () => {
    let seen: HeadersInit | undefined;
    const f: typeof fetch = async (_input, init) => {
      seen = init?.headers;
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'video/mp4' } });
    };
    const blob = await fetchBounded('https://v16-webapp-prime.tiktok.com/video/test.mp4', 5000, f);
    const headers = new Headers(seen);
    assert.equal(headers.get('referer'), 'https://www.tiktok.com/');
    assert.equal(headers.get('origin'), 'https://www.tiktok.com');
    assert.match(headers.get('user-agent') ?? '', new RegExp('Chrome/131'));
    assert.equal(blob.size, 3);
  });
  it('rejects when content-length exceeds the limit', async () => {
    const f: typeof fetch = async () => new Response(new Uint8Array(10), { headers: { 'content-length': '99999' } });
    await assert.rejects(fetchBounded('https://cdn.example.com/a.mp4', 5000, f), (e: unknown) => e instanceof AppError && e.code === 'FILE_TOO_LARGE');
  });
  it('aborts a stream that exceeds the limit without content-length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(4000));
      },
    });
    const f: typeof fetch = async () => new Response(stream);
    await assert.rejects(fetchBounded('https://cdn.example.com/a.mp4', 5000, f), (e: unknown) => e instanceof AppError && e.code === 'FILE_TOO_LARGE');
  });
  it('refuses internal media URLs', async () => {
    const f: typeof fetch = async () => new Response('x');
    await assert.rejects(fetchBounded('https://169.254.169.254/x', 5000, f), (e: unknown) => e instanceof AppError && e.code === 'UNSAFE_URL');
  });
  it('does not follow media redirects to internal hosts', async () => {
    const f: typeof fetch = async () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.1/x' } });
    await assert.rejects(fetchBounded('https://cdn.example.com/a.mp4', 5000, f), (e: unknown) => e instanceof AppError && e.code === 'UNSAFE_URL');
  });
  it('readTextLimited caps resolver responses', async () => {
    await assert.rejects(readTextLimited(new Response('x'.repeat(2000)), 100), (e: unknown) => e instanceof AppError && e.code === 'RESOLVER_FAILED');
    assert.equal(await readTextLimited(new Response('hello'), 100), 'hello');
  });
});

describe('URL extraction and sanitising', () => {
  it('extracts the first URL from free text (Arabic text, trailing punctuation)', () => {
    assert.equal(extractFirstUrl('شوف هذا الفيديو https://youtu.be/dQw4w9WgXcQ، حلو!'), 'https://youtu.be/dQw4w9WgXcQ');
    assert.equal(extractFirstUrl('(https://vimeo.com/123456789).'), 'https://vimeo.com/123456789');
    assert.equal(extractFirstUrl('tiktok.com/@u/video/7234567890123456789'), 'tiktok.com/@u/video/7234567890123456789');
    assert.equal(extractFirstUrl('no links here'), null);
  });
  it('sanitizeUrl strips credentials, fragments and tracking params', () => {
    assert.equal(sanitizeUrl('https://user:pw@www.youtube.com/watch?v=abc&utm_source=x&token=SECRET#t=5'), 'https://www.youtube.com/watch?v=abc');
    assert.equal(sanitizeUrl('https://www.tiktok.com/@u/video/1?_t=secret&_r=1'), 'https://www.tiktok.com/@u/video/1');
    assert.equal(sanitizeUrl('not a url'), '[invalid-url]');
  });
});
