import { AppError } from '../../src/utils/errors.ts';
import type { PlatformId } from '../../src/types/index.ts';
import type { RawResolverResult, Resolver } from '../../src/downloader/types.ts';

export function okResult(over: Partial<Extract<RawResolverResult, { ok: true }>> = {}): RawResolverResult {
  return {
    ok: true,
    title: 'Funny cat video',
    author: 'catlover',
    thumbnail: 'https://cdn.example.com/thumb.jpg',
    duration: 83,
    formats: [
      { id: 'v1080', kind: 'video', url: 'https://cdn.example.com/v1080.mp4', height: 1080, ext: 'mp4', size: 12_000_000 },
      { id: 'v720', kind: 'video', url: 'https://cdn.example.com/v720.mp4', height: 720, ext: 'mp4', size: 7_000_000 },
      { id: 'v480', kind: 'video', url: 'https://cdn.example.com/v480.mp4', height: 480, ext: 'mp4', size: 3_000_000 },
      { id: 'a1', kind: 'audio', url: 'https://cdn.example.com/a1.mp3', ext: 'mp3', size: 1_500_000, quality: '128kbps' },
    ],
    ...over,
  };
}

export class FakeResolver implements Resolver {
  configured = true;
  readonly calls: { url: string; platform: PlatformId }[] = [];
  private readonly responses = new Map<string, RawResolverResult | Error>();
  downloadMedia?: (sourceUrl: string, formatId: string, maxBytes: number) => Promise<Blob>;
  fallback: RawResolverResult | Error = okResult();

  set(url: string, response: RawResolverResult | Error): void {
    this.responses.set(url, response);
  }

  async resolve(url: string, platform: PlatformId): Promise<RawResolverResult> {
    this.calls.push({ url, platform });
    if (!this.configured) throw new AppError('RESOLVER_NOT_CONFIGURED');
    const r = this.responses.get(url) ?? this.fallback;
    if (r instanceof Error) throw r;
    return r;
  }
}
