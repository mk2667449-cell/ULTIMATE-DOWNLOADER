import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class RedditProvider extends BaseProvider {
  readonly id: PlatformId = 'reddit';
  readonly displayName = 'Reddit';
  readonly hosts = ['reddit.com', 'redd.it'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: true, images: true, albums: true };

  parse(url: URL): ParsedLink | null {
    const host = url.hostname.toLowerCase();
    const seg = segments(url);
    if (host === 'v.redd.it') {
      return seg[0] && /^[a-z0-9]{8,20}$/i.test(seg[0]) ? this.link(`https://v.redd.it/${seg[0]}`, seg[0], 'video') : null;
    }
    if (host === 'redd.it' || host === 'www.redd.it') {
      return seg[0] && /^[a-z0-9]{5,10}$/i.test(seg[0]) ? this.link(`https://www.reddit.com/comments/${seg[0]}/`, seg[0], 'unknown') : null;
    }
    if (host === 'i.redd.it' || host === 'preview.redd.it') return null;
    if (seg[0] === 'r' && seg[1] && /^\w{2,25}$/.test(seg[1])) {
      if (seg[2] === 'comments' && seg[3] && /^[a-z0-9]{5,10}$/i.test(seg[3])) {
        return this.link(`https://www.reddit.com/r/${seg[1]}/comments/${seg[3]}/`, seg[3], 'unknown');
      }
      if (seg[2] === 's' && seg[3] && /^[\w-]{5,20}$/.test(seg[3])) {
        return this.link(`https://www.reddit.com/r/${seg[1]}/s/${seg[3]}`, seg[3], 'unknown', true);
      }
    }
    if (seg[0] === 'comments' && seg[1] && /^[a-z0-9]{5,10}$/i.test(seg[1])) {
      return this.link(`https://www.reddit.com/comments/${seg[1]}/`, seg[1], 'unknown');
    }
    return null;
  }
}
