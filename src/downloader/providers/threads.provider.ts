import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class ThreadsProvider extends BaseProvider {
  readonly id: PlatformId = 'threads';
  readonly displayName = 'Threads';
  readonly hosts = ['threads.net', 'threads.com'];
  readonly capabilities: ProviderCapabilities = { video: true, audio: false, images: true, albums: true };

  parse(url: URL): ParsedLink | null {
    const [user, kind, code] = segments(url);
    if (!user || !/^@[\w.]{1,40}$/.test(user) || kind !== 'post' || !code || !/^[\w-]{5,20}$/.test(code)) return null;
    return this.link(`https://www.threads.com/${user}/post/${code}`, code, 'unknown');
  }
}
