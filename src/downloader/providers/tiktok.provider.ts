import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class TikTokProvider extends BaseProvider {
  readonly id: PlatformId = 'tiktok';
  readonly displayName = 'TikTok';
  readonly hosts = ['tiktok.com'];
  override readonly shortHosts = ['vm.tiktok.com', 'vt.tiktok.com'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: true, images: true, albums: true };

  parse(url: URL): ParsedLink | null {
    const host = url.hostname.toLowerCase();
    const seg = segments(url);
    if (this.shortHosts.some((shortHost) => host === shortHost || host.endsWith(`.${shortHost}`))) {
      const code = seg[0];
      return code && /^[\w-]{5,20}$/.test(code) ? this.link(`https://${host}/${code}/`, code, 'video', true) : null;
    }
    if (seg[0] === 't' && seg[1] && /^[\w-]{5,20}$/.test(seg[1])) {
      // TikTok's /t/<share-code> URL is already a valid yt-dlp input.
      // Do not expand it with the Worker's HTML redirect fetcher: TikTok often
      // resolves this route with client-side navigation rather than an HTTP 3xx.
      return this.link(`https://www.tiktok.com/t/${seg[1]}/`, seg[1], 'video');
    }
    const [user, kind, id] = seg;
    if (user && /^@[\w.]{1,40}$/.test(user) && (kind === 'video' || kind === 'photo') && id && /^\d{8,25}$/.test(id)) {
      return this.link(`https://www.tiktok.com/${user}/${kind}/${id}`, id, kind === 'photo' ? 'album' : 'video');
    }
    return null;
  }
}
