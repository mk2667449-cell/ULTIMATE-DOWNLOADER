import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class VimeoProvider extends BaseProvider {
  readonly id: PlatformId = 'vimeo';
  readonly displayName = 'Vimeo';
  readonly hosts = ['vimeo.com'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: true, images: false, albums: false };

  parse(url: URL): ParsedLink | null {
    const host = url.hostname.toLowerCase();
    const seg = segments(url);
    const isId = (s: string | undefined): s is string => !!s && /^\d{6,12}$/.test(s);
    let id: string | undefined;
    let hash: string | undefined;
    if (host === 'player.vimeo.com' && seg[0] === 'video') id = seg[1];
    else if (isId(seg[0])) {
      id = seg[0];
      hash = seg[1] && /^[a-f0-9]{8,16}$/i.test(seg[1]) ? seg[1] : undefined;
    } else if (seg[0] === 'channels' || seg[0] === 'groups') id = [...seg].reverse().find(isId);
    if (!isId(id)) return null;
    return this.link(`https://vimeo.com/${id}${hash ? `/${hash}` : ''}`, id, 'video');
  }
}
