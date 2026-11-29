import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detect } from '../src/downloader/detector.ts';
import { createDefaultRegistry } from '../src/downloader/providers/index.ts';
import { PLATFORM_IDS } from '../src/types/index.ts';
import { AppError } from '../src/utils/errors.ts';

const registry = createDefaultRegistry();

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
}

describe('platform detection and canonicalisation', () => {
  const cases: [string, string, string, boolean?][] = [
    // [input, platform, canonical, needsExpansion]
    ['https://www.tiktok.com/@some.user/video/7234567890123456789?is_from_webapp=1&sender_device=pc', 'tiktok', 'https://www.tiktok.com/@some.user/video/7234567890123456789'],
    ['https://vm.tiktok.com/ZMabc123/', 'tiktok', 'https://vm.tiktok.com/ZMabc123/', true],
    ['https://www.vm.tiktok.com/ZMabc123/', 'tiktok', 'https://www.vm.tiktok.com/ZMabc123/', true],
    ['https://www.vt.tiktok.com/ZMabc123/', 'tiktok', 'https://www.vt.tiktok.com/ZMabc123/', true],
    ['https://www.tiktok.com/@u/photo/7234567890123456789', 'tiktok', 'https://www.tiktok.com/@u/photo/7234567890123456789'],
    ['https://www.instagram.com/reel/Cabc123XYZ/?igsh=abc', 'instagram', 'https://www.instagram.com/reel/Cabc123XYZ/'],
    ['https://www.instagram.com/p/Cabc123XYZ/', 'instagram', 'https://www.instagram.com/p/Cabc123XYZ/'],
    ['https://www.instagram.com/someone/reel/Cabc123XYZ/', 'instagram', 'https://www.instagram.com/reel/Cabc123XYZ/'],
    ['https://youtu.be/dQw4w9WgXcQ?si=xyz', 'youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=10s', 'youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://www.facebook.com/watch/?v=123456789012345', 'facebook', 'https://www.facebook.com/watch/?v=123456789012345'],
    ['https://www.facebook.com/somepage/videos/123456789012345/', 'facebook', 'https://www.facebook.com/watch/?v=123456789012345'],
    ['https://www.facebook.com/reel/123456789012345', 'facebook', 'https://www.facebook.com/reel/123456789012345'],
    ['https://fb.watch/abcDEF12/', 'facebook', 'https://fb.watch/abcDEF12/', true],
    ['https://www.facebook.com/share/v/AbCdEf123/', 'facebook', 'https://www.facebook.com/share/v/AbCdEf123/', true],
    ['https://x.com/someone/status/1234567890123456789?s=20', 'x', 'https://x.com/someone/status/1234567890123456789'],
    ['https://twitter.com/someone/status/1234567890123456789', 'x', 'https://x.com/someone/status/1234567890123456789'],
    ['https://www.pinterest.com/pin/123456789012/', 'pinterest', 'https://www.pinterest.com/pin/123456789012/'],
    ['https://www.pinterest.co.uk/pin/some-title--123456789012/', 'pinterest', 'https://www.pinterest.com/pin/123456789012/'],
    ['https://pin.it/4abcXYZ', 'pinterest', 'https://pin.it/4abcXYZ', true],
    ['https://www.reddit.com/r/videos/comments/abc123/some_title/', 'reddit', 'https://www.reddit.com/r/videos/comments/abc123/'],
    ['https://v.redd.it/abcdef123456', 'reddit', 'https://v.redd.it/abcdef123456'],
    ['https://www.reddit.com/r/videos/s/AbCdEfGh12', 'reddit', 'https://www.reddit.com/r/videos/s/AbCdEfGh12', true],
    ['https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAYc2NybWh1dXBsAZhd1x2NAZhd1x1_AAAAAA', 'snapchat', 'https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAYc2NybWh1dXBsAZhd1x2NAZhd1x1_AAAAAA'],
    ['https://www.threads.net/@someone/post/Cabc123XYZ', 'threads', 'https://www.threads.com/@someone/post/Cabc123XYZ'],
    ['https://vimeo.com/123456789', 'vimeo', 'https://vimeo.com/123456789'],
    ['https://player.vimeo.com/video/123456789', 'vimeo', 'https://vimeo.com/123456789'],
    ['https://www.dailymotion.com/video/x8abcd1', 'dailymotion', 'https://www.dailymotion.com/video/x8abcd1'],
    ['https://dai.ly/x8abcd1', 'dailymotion', 'https://www.dailymotion.com/video/x8abcd1'],
    ['https://clips.twitch.tv/FunnyClipSlug-abc123', 'twitch', 'https://clips.twitch.tv/FunnyClipSlug-abc123'],
    ['https://www.twitch.tv/somechannel/clip/FunnyClipSlug-abc123', 'twitch', 'https://clips.twitch.tv/FunnyClipSlug-abc123'],
  ];

  for (const [input, platform, canonical, expansion] of cases) {
    it(`${platform}: ${input.slice(0, 70)}`, () => {
      const d = detect(registry, input);
      assert.equal(d.provider.id, platform);
      assert.equal(d.parsed.canonicalUrl, canonical);
      assert.equal(d.parsed.needsExpansion, expansion ?? false);
    });
  }

  it('every platform in the spec has a registered provider', () => {
    const ids = registry.all().map((p) => p.id).sort();
    assert.deepEqual(ids, [...PLATFORM_IDS].sort());
  });

  it('accepts links without a scheme and upgrades http to https', () => {
    assert.equal(detect(registry, 'youtube.com/watch?v=dQw4w9WgXcQ').provider.id, 'youtube');
    assert.equal(detect(registry, 'http://youtu.be/dQw4w9WgXcQ').provider.id, 'youtube');
  });
});

describe('unsupported / invalid links', () => {
  it('unknown platform', () => assert.equal(codeOf(() => detect(registry, 'https://example.com/video/1')), 'UNSUPPORTED_PLATFORM'));
  it('supported platform but not a content link (profile page)', () => {
    assert.equal(codeOf(() => detect(registry, 'https://www.instagram.com/someone/')), 'UNSUPPORTED_CONTENT');
    assert.equal(codeOf(() => detect(registry, 'https://www.youtube.com/@channel')), 'UNSUPPORTED_CONTENT');
    assert.equal(codeOf(() => detect(registry, 'https://www.youtube.com/playlist?list=PL123')), 'UNSUPPORTED_CONTENT');
    assert.equal(codeOf(() => detect(registry, 'https://www.twitch.tv/videos/123456789')), 'UNSUPPORTED_CONTENT');
  });
  it('lookalike domains are not treated as the platform', () => {
    assert.equal(codeOf(() => detect(registry, 'https://tiktok.com.evil.example/@u/video/7234567890123456789')), 'UNSUPPORTED_PLATFORM');
    assert.equal(codeOf(() => detect(registry, 'https://nottiktok.com/@u/video/7234567890123456789')), 'UNSUPPORTED_PLATFORM');
    assert.equal(codeOf(() => detect(registry, 'https://evil.example/?u=https://youtube.com/watch?v=dQw4w9WgXcQ')), 'UNSUPPORTED_PLATFORM');
  });
  it('garbage input', () => {
    assert.equal(codeOf(() => detect(registry, 'not a url at all')), 'INVALID_URL');
    assert.equal(codeOf(() => detect(registry, 'ftp://youtube.com/watch?v=dQw4w9WgXcQ')), 'UNSAFE_URL');
  });
});
