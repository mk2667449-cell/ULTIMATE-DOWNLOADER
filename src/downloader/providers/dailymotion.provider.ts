import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class DailymotionProvider extends BaseProvider {
  readonly id: PlatformId = 'dailymotion';
  readonly displayName = 'Dailymotion';
  readonly hosts = ['dailymotion.com'];
  override readonly shortHosts = ['dai.ly'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: true, images: false, albums: false };

  parse(url: URL): ParsedLink | null {
    const seg = segments(url);
    const id = url.hostname.toLowerCase() === 'dai.ly' ? seg[0] : seg[0] === 'video' ? seg[1] : undefined;
    if (!id || !/^[a-z0-9]{5,12}$/i.test(id)) return null;
    return this.link(`https://www.dailymotion.com/video/${id}`, id, 'video');
  }
}
