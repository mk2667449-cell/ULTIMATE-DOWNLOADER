import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DownloadEngine } from '../src/downloader/engine.ts';
import { createDefaultRegistry } from '../src/downloader/providers/index.ts';
import type { CacheRepo } from '../src/database/repositories/cache.repo.ts';
import type { Resolver } from '../src/downloader/types.ts';

it('passes a TikTok short URL to resolver when HTTP expansion yields no redirect', async () => {
  const engine = new DownloadEngine({
    registry: createDefaultRegistry(),
    resolver: { configured: true } as Resolver,
    fetchImpl: async () => new Response('TikTok landing page', { status: 200 }),
    cache: {} as CacheRepo,
    now: () => 1,
    isPlatformEnabled: async () => true,
  });
  const prepared = await engine.prepare('https://vm.tiktok.com/ZSsyXoK6s/');
  assert.equal(prepared.provider.id, 'tiktok');
  assert.equal(prepared.detection.parsed.needsExpansion, true);
  assert.equal(prepared.detection.parsed.canonicalUrl, 'https://vm.tiktok.com/ZSsyXoK6s/');
});
