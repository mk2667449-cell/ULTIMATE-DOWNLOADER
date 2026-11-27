import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class XProvider extends BaseProvider {
  readonly id: PlatformId = 'x';
  readonly displayName = 'X (Twitter)';
  readonly hosts = ['x.com', 'twitter.com'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: false, images: true, albums: true };

  parse(url: URL): ParsedLink | null {
    const [user, kind, id] = segments(url);
    if (kind !== 'status' || !user || !id || !/^\d{5,25}$/.test(id)) return null;
    if (user !== 'i' && !/^\w{1,50}$/.test(user)) return null;
    return this.link(`https://x.com/${user}/status/${id}`, id, 'unknown');
  }
}
