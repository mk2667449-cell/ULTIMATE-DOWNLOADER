import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class InstagramProvider extends BaseProvider {
  readonly id: PlatformId = 'instagram';
  readonly displayName = 'Instagram';
  readonly hosts = ['instagram.com'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: true, images: true, albums: true };

  parse(url: URL): ParsedLink | null {
    let seg = segments(url);
    // /<username>/p/<code>/ and /<username>/reel/<code>/ variants
    if (seg.length >= 3 && ['p', 'reel', 'reels', 'tv'].includes(seg[1] ?? '')) seg = seg.slice(1);
    const [kind, code] = seg;
    if (!kind || !code || !/^[\w-]{5,20}$/.test(code)) return null;
    if (kind === 'p') return this.link(`https://www.instagram.com/p/${code}/`, code, 'unknown');
    if (kind === 'reel' || kind === 'reels') return this.link(`https://www.instagram.com/reel/${code}/`, code, 'video');
    if (kind === 'tv') return this.link(`https://www.instagram.com/tv/${code}/`, code, 'video');
    return null;
  }
}
