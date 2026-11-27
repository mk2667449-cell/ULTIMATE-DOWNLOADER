import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

/** Only PUBLIC Spotlight / shared links are supported. Private stories need a login and are not supported. */
export class SnapchatProvider extends BaseProvider {
  readonly id: PlatformId = 'snapchat';
  readonly displayName = 'Snapchat (Spotlight)';
  readonly hosts = ['snapchat.com'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: false, images: false, albums: false };

  parse(url: URL): ParsedLink | null {
    const seg = segments(url);
    if (seg[0] === 'spotlight' && seg[1] && /^[\w-]{10,80}$/.test(seg[1])) {
      return this.link(`https://www.snapchat.com/spotlight/${seg[1]}`, seg[1], 'video');
    }
    if (seg[0] === 't' && seg[1] && /^[\w-]{4,30}$/.test(seg[1])) {
      return this.link(`https://www.snapchat.com/t/${seg[1]}`, seg[1], 'video', true);
    }
    return null;
  }
}
