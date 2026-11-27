import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

/** Only public CLIPS are supported. Live streams and VODs are intentionally not supported. */
export class TwitchProvider extends BaseProvider {
  readonly id: PlatformId = 'twitch';
  readonly displayName = 'Twitch (Clips)';
  readonly hosts = ['twitch.tv'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: false, images: false, albums: false };

  parse(url: URL): ParsedLink | null {
    const host = url.hostname.toLowerCase();
    const seg = segments(url);
    let slug: string | undefined;
    if (host === 'clips.twitch.tv') slug = seg[0];
    else if (seg[1] === 'clip') slug = seg[2];
    if (!slug || !/^[\w-]{5,100}$/.test(slug)) return null;
    return this.link(`https://clips.twitch.tv/${slug}`, slug, 'video');
  }
}
