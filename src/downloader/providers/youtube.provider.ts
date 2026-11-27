import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

const VIDEO_ID = /^[\w-]{11}$/;

export class YouTubeProvider extends BaseProvider {
  readonly id: PlatformId = 'youtube';
  readonly displayName = 'YouTube';
  readonly hosts = ['youtube.com', 'youtu.be'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: true, images: false, albums: false };

  parse(url: URL): ParsedLink | null {
    const host = url.hostname.toLowerCase();
    const seg = segments(url);
    let id: string | undefined;
    if (host === 'youtu.be') id = seg[0];
    else if (seg[0] === 'watch') id = url.searchParams.get('v') ?? undefined;
    else if (['shorts', 'live', 'embed', 'v'].includes(seg[0] ?? '')) id = seg[1];
    if (!id || !VIDEO_ID.test(id)) return null;
    return this.link(`https://www.youtube.com/watch?v=${id}`, id, 'video');
  }
}
