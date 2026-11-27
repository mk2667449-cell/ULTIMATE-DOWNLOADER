import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class FacebookProvider extends BaseProvider {
  readonly id: PlatformId = 'facebook';
  readonly displayName = 'Facebook';
  readonly hosts = ['facebook.com', 'fb.com'];
  override readonly shortHosts = ['fb.watch'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: true, images: true, albums: true };

  parse(url: URL): ParsedLink | null {
    const host = url.hostname.toLowerCase();
    const seg = segments(url);
    if (host === 'fb.watch') {
      const code = seg[0];
      return code && /^[\w-]{4,30}$/.test(code) ? this.link(`https://fb.watch/${code}/`, code, 'video', true) : null;
    }
    const v = url.searchParams.get('v');
    if ((seg[0] === 'watch' || seg[0] === 'video.php') && v && /^\d{5,25}$/.test(v)) {
      return this.link(`https://www.facebook.com/watch/?v=${v}`, v, 'video');
    }
    if (seg[0] === 'reel' && seg[1] && /^\d{5,25}$/.test(seg[1])) {
      return this.link(`https://www.facebook.com/reel/${seg[1]}`, seg[1], 'video');
    }
    if (seg[0] === 'share' && ['v', 'r', 'p'].includes(seg[1] ?? '') && seg[2] && /^[\w-]{5,40}$/.test(seg[2])) {
      return this.link(`https://www.facebook.com/share/${seg[1]}/${seg[2]}/`, seg[2], seg[1] === 'p' ? 'unknown' : 'video', true);
    }
    const videosAt = seg.indexOf('videos');
    if (videosAt >= 1) {
      const id = [...seg.slice(videosAt + 1)].reverse().find((s) => /^\d{5,25}$/.test(s));
      if (id) return this.link(`https://www.facebook.com/watch/?v=${id}`, id, 'video');
    }
    if (seg[1] === 'posts' && seg[2] && /^[\w-]{5,60}$/.test(seg[2]) && /^[\w.-]{1,80}$/.test(seg[0] ?? '')) {
      return this.link(`https://www.facebook.com/${seg[0]}/posts/${seg[2]}`, seg[2], 'unknown');
    }
    const fbid = url.searchParams.get('fbid');
    if (seg[0] === 'photo.php' && fbid && /^\d{5,25}$/.test(fbid)) {
      return this.link(`https://www.facebook.com/photo.php?fbid=${fbid}`, fbid, 'image');
    }
    return null;
  }
}
