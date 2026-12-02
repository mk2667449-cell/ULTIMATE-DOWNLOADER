import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTestDb } from './helpers/d1-mock.ts';
import { Db } from '../src/database/client.ts';
import { CacheRepo } from '../src/database/repositories/cache.repo.ts';
import { DownloadEngine } from '../src/downloader/engine.ts';
import { buildMediaInfo, parseResolverResponse, pickAudio, pickImages, pickVideo } from '../src/downloader/media.ts';
import { createDefaultRegistry } from '../src/downloader/providers/index.ts';
import { HttpResolver } from '../src/downloader/resolver.ts';
import type { ParsedLink } from '../src/downloader/types.ts';
import { AppError } from '../src/utils/errors.ts';
import { FakeResolver, okResult } from './helpers/fake-resolver.ts';

const parsed: ParsedLink = {
  platform: 'tiktok',
  contentId: '1',
  canonicalUrl: 'https://www.tiktok.com/@u/video/7234567890123456789',
  contentType: 'video',
  needsExpansion: false,
};
const ok = okResult() as Extract<ReturnType<typeof okResult>, { ok: true }>;

function code(e: unknown): string {
  return e instanceof AppError ? e.code : 'OTHER';
}

describe('resolver response validation', () => {
  it('accepts a valid response', () => {
    const r = parseResolverResponse({ ok: true, title: 'T', formats: [{ kind: 'video', url: 'https://cdn.example.com/a.mp4', height: 720, size: 100 }] });
    assert.equal(r.ok, true);
  });
  it('rejects non-objects, missing ok flag and missing formats', () => {
    for (const bad of [null, 'x', 5, [], {}, { ok: true }, { ok: true, formats: 'no' }]) {
      assert.throws(() => parseResolverResponse(bad), (e: unknown) => code(e) === 'RESOLVER_FAILED');
    }
  });
  it('passes through structured failures', () => {
    const r = parseResolverResponse({ ok: false, error: 'private' });
    assert.deepEqual(r, { ok: false, error: 'private' });
  });
  it('drops malformed formats and out-of-range numbers', () => {
    const r = parseResolverResponse({ ok: true, formats: [{ kind: 'video' }, { url: 'https://a.example.com/x' }, 5, { kind: 'video', url: 'https://a.example.com/x', height: -3, size: -1 }] });
    assert.equal(r.ok && r.formats.length, 1);
    assert.equal(r.ok && r.formats[0]?.height, undefined);
    assert.equal(r.ok && r.formats[0]?.size, undefined);
  });
});

describe('buildMediaInfo', () => {
  it('builds sorted formats, content type, quality labels', () => {
    const info = buildMediaInfo(ok, parsed);
    assert.equal(info.contentType, 'video');
    assert.equal(info.durationSec, 83);
    assert.equal(pickVideo(info)?.height, 1080);
    assert.equal(pickVideo(info, 480)?.height, 480);
    assert.equal(pickVideo(info, 999)?.height, 1080, 'unknown quality falls back to the best');
    assert.equal(pickAudio(info)?.kind, 'audio');
    assert.equal(pickImages(info).length, 0);
    assert.equal(info.formats.find((f) => f.id === 'v720')?.quality, '720p');
  });
  it('drops formats with unsafe URLs (SSRF) and unsafe thumbnails', () => {
    const info = buildMediaInfo(
      { ok: true, thumbnail: 'https://169.254.169.254/t.jpg', formats: [{ kind: 'video', url: 'https://10.0.0.1/a.mp4' }, { kind: 'video', url: 'http://cdn.example.com/a.mp4' }, { kind: 'video', url: 'https://cdn.example.com/ok.mp4' }] },
      parsed,
    );
    assert.equal(info.formats.length, 1);
    assert.equal(info.thumbnailUrl, undefined);
  });
  it('throws NO_MEDIA when nothing usable remains', () => {
    assert.throws(() => buildMediaInfo({ ok: true, formats: [{ kind: 'video', url: 'https://127.0.0.1/a.mp4' }] }, parsed), (e: unknown) => code(e) === 'NO_MEDIA');
    assert.throws(() => buildMediaInfo({ ok: true, formats: [{ kind: 'weird', url: 'https://cdn.example.com/a' }] }, parsed), (e: unknown) => code(e) === 'NO_MEDIA');
  });
  it('detects image albums and single images', () => {
    const album = buildMediaInfo({ ok: true, formats: [1, 2, 3].map((i) => ({ kind: 'image', url: `https://cdn.example.com/${i}.jpg` })) }, parsed);
    assert.equal(album.contentType, 'album');
    assert.equal(pickImages(album).length, 3);
    const single = buildMediaInfo({ ok: true, formats: [{ kind: 'image', url: 'https://cdn.example.com/1.jpg' }] }, parsed);
    assert.equal(single.contentType, 'image');
  });
  it('de-duplicates identical URLs', () => {
    const info = buildMediaInfo({ ok: true, formats: [{ kind: 'video', url: 'https://cdn.example.com/a.mp4' }, { kind: 'video', url: 'https://cdn.example.com/a.mp4' }] }, parsed);
    assert.equal(info.formats.length, 1);
  });
});

describe('HttpResolver (external provider client)', () => {
  const jsonResponse = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const make = (f: typeof fetch, base: string | undefined = 'https://resolver.example.com/', key: string | undefined = 'k'): HttpResolver =>
    new HttpResolver({ baseUrl: base, apiKey: key, fetchImpl: f, sleep: async () => undefined });

  it('is not configured without an https URL', async () => {
    for (const base of ['', 'http://insecure.example.com', 'ftp://x.example.com']) {
      const r = make(async () => jsonResponse({}), base);
      assert.equal(r.configured, false);
      await assert.rejects(r.resolve('https://x', 'tiktok'), (e: unknown) => code(e) === 'RESOLVER_NOT_CONFIGURED');
    }
  });
  it('sends the documented request (POST /resolve, bearer key) and parses the answer', async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const r = make(async (input, init) => {
      seen = { url: String(input), ...(init ? { init } : {}) };
      return jsonResponse(okResult());
    });
    const res = await r.resolve('https://www.tiktok.com/@u/video/1', 'tiktok');
    assert.equal(res.ok, true);
    assert.equal(seen?.url, 'https://resolver.example.com/resolve');
    assert.equal(seen?.init?.method, 'POST');
    assert.equal((seen?.init?.headers as Record<string, string>)['Authorization'], 'Bearer k');
    assert.equal((seen?.init?.headers as Record<string, string>)['X-API-Key'], 'k');
    assert.deepEqual(JSON.parse(String(seen?.init?.body)), { url: 'https://www.tiktok.com/@u/video/1', platform: 'tiktok' });
  });
  it('wakes and diagnoses the resolver health endpoint', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const r = make(async (input, init) => {
      seen.push({ url: String(input), headers: init?.headers as Record<string, string> });
      return jsonResponse({ status: 'ok' });
    });
    await r.wake();
    const d = await r.diagnose();
    assert.equal(d.configured, true);
    assert.equal(d.host, 'resolver.example.com');
    assert.equal(d.healthStatus, 200);
    assert.equal(d.authStatus, 200);
    assert.equal(seen.length, 3);
    assert.deepEqual(seen.map((x) => x.url), ['https://resolver.example.com/health', 'https://resolver.example.com/health', 'https://resolver.example.com/auth-check']);
    assert.ok(seen.every((x) => x.headers.Authorization === 'Bearer k' && x.headers['X-API-Key'] === 'k'));
  });
  it('retries once on 5xx and then succeeds', async () => {
    let n = 0;
    const r = make(async () => (++n === 1 ? new Response('x', { status: 503 }) : jsonResponse(okResult())));
    assert.equal((await r.resolve('https://x.example.com/a', 'x')).ok, true);
    assert.equal(n, 2);
  });
  it('gives up after the retry and reports RESOLVER_FAILED', async () => {
    let n = 0;
    const r = make(async () => {
      n++;
      return new Response('x', { status: 500 });
    });
    await assert.rejects(r.resolve('https://x.example.com/a', 'x'), (e: unknown) => code(e) === 'RESOLVER_FAILED');
    assert.equal(n, 2);
  });
  it('distinguishes wrong resolver paths, auth failures, unavailable content, and busy responses', async () => {
    const cases: [number, string][] = [
      [404, 'RESOLVER_MISCONFIGURED'],
      [410, 'CONTENT_UNAVAILABLE'],
      [451, 'CONTENT_UNAVAILABLE'],
      [429, 'RESOLVER_BUSY'],
      [401, 'RESOLVER_AUTH'],
      [403, 'RESOLVER_AUTH'],
    ];
    for (const [status, expected] of cases) {
      let n = 0;
      const r = make(async () => {
        n++;
        return new Response('not found', { status });
      });
      await assert.rejects(r.resolve('https://x.example.com/a', 'x'), (e: unknown) => code(e) === expected, String(status));
      assert.equal(n, 1, `status ${status} must not be retried`);
    }
  });
  it('accepts a structured resolver response for genuinely unavailable media', async () => {
    const r = make(async () => jsonResponse({ ok: false, error: 'unavailable' }, 404));
    assert.deepEqual(await r.resolve('https://x.example.com/a', 'x'), { ok: false, error: 'unavailable' });
  });
  it('maps timeouts to RESOLVER_TIMEOUT', async () => {
    const r = make(async () => {
      const e = new Error('timed out');
      e.name = 'TimeoutError';
      throw e;
    });
    await assert.rejects(r.resolve('https://x.example.com/a', 'x'), (e: unknown) => code(e) === 'RESOLVER_TIMEOUT');
  });
  it('rejects invalid JSON and oversized responses', async () => {
    await assert.rejects(make(async () => new Response('<html>')).resolve('https://x.example.com/a', 'x'), (e: unknown) => code(e) === 'RESOLVER_FAILED');
    await assert.rejects(make(async () => new Response('x'.repeat(600_000))).resolve('https://x.example.com/a', 'x'), (e: unknown) => code(e) === 'RESOLVER_FAILED');
  });
});

describe('providers: capability honesty and error mapping', () => {
  it('maps resolver failure reasons to user-facing error codes', async () => {
    const registry = createDefaultRegistry();
    const provider = registry.byId('tiktok');
    assert.ok(provider);
    const cases: [string, string][] = [['private', 'CONTENT_PRIVATE'], ['login_required', 'CONTENT_PRIVATE'], ['drm', 'CONTENT_PRIVATE'], ['removed', 'CONTENT_UNAVAILABLE'], ['not_found', 'CONTENT_UNAVAILABLE'], ['unsupported', 'UNSUPPORTED_CONTENT'], ['no_media', 'NO_MEDIA'], ['resolver_error', 'RESOLVER_FAILED'], ['weird', 'RESOLVER_FAILED']];
    for (const [reason, expected] of cases) {
      const resolver = new FakeResolver();
      resolver.fallback = { ok: false, error: reason };
      await assert.rejects(provider.resolve(parsed, resolver), (e: unknown) => code(e) === expected, reason);
    }
  });
  it('declared capabilities are consistent with each platform (no audio claim for image-only platforms)', () => {
    const registry = createDefaultRegistry();
    assert.equal(registry.byId('pinterest')?.capabilities.audio, false);
    assert.equal(registry.byId('snapchat')?.capabilities.images, false);
    assert.equal(registry.byId('youtube')?.capabilities.albums, false);
    assert.equal(registry.byId('tiktok')?.capabilities.albums, true);
  });
});

describe('DownloadEngine', () => {
  async function engine(opts: { enabled?: boolean; fetchImpl?: typeof fetch; resolver?: FakeResolver } = {}) {
    const d1 = createTestDb();
    const resolver = opts.resolver ?? new FakeResolver();
    let t = 1000;
    const e = new DownloadEngine({
      registry: createDefaultRegistry(),
      resolver,
      fetchImpl: opts.fetchImpl ?? (async () => new Response('x')),
      cache: new CacheRepo(new Db(d1)),
      now: () => t,
      isPlatformEnabled: async () => opts.enabled ?? true,
    });
    return { e, resolver, tick: (s: number) => (t += s) };
  }

  it('recognizes TikTok /t/ share links, short links, and canonical video URLs', async () => {
    const { e } = await engine();
    const share = e.detect('https://www.tiktok.com/t/ZS9PsCndQB6GP-0AcN2/');
    assert.equal(share.provider.id, 'tiktok');
    assert.equal(share.parsed.contentType, 'video');
    assert.equal(share.parsed.contentId, 'ZS9PsCndQB6GP-0AcN2');
    const short = e.detect('https://vm.tiktok.com/ZSsSrTaTQ/');
    assert.equal(short.provider.id, 'tiktok');
    assert.equal(short.parsed.needsExpansion, true);
    const canonical = e.detect('https://www.tiktok.com/@creator/video/7234567890123456789');
    assert.equal(canonical.provider.id, 'tiktok');
    assert.equal(canonical.parsed.contentId, '7234567890123456789');
  });

  it('analyzes a link end to end', async () => {
    const { e } = await engine();
    const { provider, info } = await e.analyze('https://www.tiktok.com/@u/video/7234567890123456789');
    assert.equal(provider.id, 'tiktok');
    assert.equal(info.platform, 'tiktok');
    assert.ok(info.formats.length >= 3);
  });
  it('caches resolutions and expires the cache', async () => {
    const { e, resolver, tick } = await engine();
    const url = 'https://www.tiktok.com/@u/video/7234567890123456789';
    await e.analyze(url);
    const second = await e.analyze(url);
    assert.equal(second.fromCache, true);
    assert.equal(resolver.calls.length, 1);
    tick(601);
    const third = await e.analyze(url);
    assert.equal(third.fromCache, false);
    assert.equal(resolver.calls.length, 2);
  });
  it('rejects disabled platforms before calling the resolver', async () => {
    const { e, resolver } = await engine({ enabled: false });
    await assert.rejects(e.analyze('https://www.tiktok.com/@u/video/7234567890123456789'), (er: unknown) => code(er) === 'PLATFORM_DISABLED');
    assert.equal(resolver.calls.length, 0);
  });
  it('expands short links safely and resolves the final URL', async () => {
    const f: typeof fetch = async (input) =>
      String(input).includes('vm.tiktok.com') ? new Response(null, { status: 301, headers: { location: 'https://www.tiktok.com/@u/video/7234567890123456789?utm=1' } }) : new Response('x');
    const { e, resolver } = await engine({ fetchImpl: f });
    await e.analyze('https://vm.tiktok.com/ZMabc123/');
    assert.equal(resolver.calls[0]?.url, 'https://www.tiktok.com/@u/video/7234567890123456789');
  });
  it('rejects a short link that redirects to another platform, and keeps the short link for non-content pages', async () => {
    const other: typeof fetch = async () => new Response(null, { status: 301, headers: { location: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } });
    await assert.rejects((await engine({ fetchImpl: other })).e.analyze('https://vm.tiktok.com/ZMabc123/'), (er: unknown) => code(er) === 'UNSUPPORTED_CONTENT');
    const profile: typeof fetch = async (input) =>
      String(input).includes('vm.tiktok.com') ? new Response(null, { status: 301, headers: { location: 'https://www.tiktok.com/@someone' } }) : new Response('x');
    const kept = await engine({ fetchImpl: profile });
    await kept.e.analyze('https://vm.tiktok.com/ZMabc123/');
    assert.equal(kept.resolver.calls[0]?.url, 'https://vm.tiktok.com/ZMabc123/');
  });
  it('does not fetch the final content page after a redirect (fewer requests to the platform)', async () => {
    const urls: string[] = [];
    const f: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response(null, { status: 301, headers: { location: 'https://www.tiktok.com/@u/video/7234567890123456789' } });
    };
    const { e } = await engine({ fetchImpl: f });
    await e.analyze('https://vm.tiktok.com/ZMabc123/');
    assert.deepEqual(urls, ['https://vm.tiktok.com/ZMabc123/']);
  });
  it('propagates resolver errors', async () => {
    const resolver = new FakeResolver();
    resolver.fallback = new AppError('RESOLVER_TIMEOUT');
    const { e } = await engine({ resolver });
    await assert.rejects(e.analyze('https://www.tiktok.com/@u/video/7234567890123456789'), (er: unknown) => code(er) === 'RESOLVER_TIMEOUT');
  });
});
