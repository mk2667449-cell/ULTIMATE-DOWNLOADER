import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class PinterestProvider extends BaseProvider {
  readonly id: PlatformId = 'pinterest';
  readonly displayName = 'Pinterest';
  readonly hosts = ['pinterest.com'];
  override readonly shortHosts = ['pin.it'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: false, images: true, albums: false };

  /** Pinterest runs on many country domains (pinterest.co.uk, pinterest.fr …). */
  override matchesHost(host: string): boolean {
    const h = host.toLowerCase().replace(/\.$/, '');
    return /(^|\.)pinterest\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h) || h === 'pin.it';
  }

  parse(url: URL): ParsedLink | null {
    const host = url.hostname.toLowerCase();
    const seg = segments(url);
    if (host === 'pin.it') {
      const code = seg[0];
      return code && /^[\w-]{4,20}$/.test(code) ? this.link(`https://pin.it/${code}`, code, 'unknown', true) : null;
    }
    if (seg[0] !== 'pin' || !seg[1]) return null;
    const id = /(\d{6,25})\/?$/.exec(seg[1])?.[1];
    return id ? this.link(`https://www.pinterest.com/pin/${id}/`, id, 'unknown') : null;
  }
}
