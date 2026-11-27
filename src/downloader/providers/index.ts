import type { PlatformId } from '../../types/index.ts';
import type { BaseProvider } from './base.provider.ts';
import { DailymotionProvider } from './dailymotion.provider.ts';
import { FacebookProvider } from './facebook.provider.ts';
import { InstagramProvider } from './instagram.provider.ts';
import { PinterestProvider } from './pinterest.provider.ts';
import { RedditProvider } from './reddit.provider.ts';
import { SnapchatProvider } from './snapchat.provider.ts';
import { ThreadsProvider } from './threads.provider.ts';
import { TikTokProvider } from './tiktok.provider.ts';
import { TwitchProvider } from './twitch.provider.ts';
import { VimeoProvider } from './vimeo.provider.ts';
import { XProvider } from './x.provider.ts';
import { YouTubeProvider } from './youtube.provider.ts';

export class ProviderRegistry {
  private readonly providers: readonly BaseProvider[];

  constructor(providers: readonly BaseProvider[]) {
    this.providers = providers;
  }

  all(): readonly BaseProvider[] {
    return this.providers;
  }

  byId(id: PlatformId): BaseProvider | undefined {
    return this.providers.find((p) => p.id === id);
  }

  findByHost(host: string): BaseProvider | undefined {
    return this.providers.find((p) => p.matchesHost(host));
  }

  isKnownHost(host: string): boolean {
    return this.findByHost(host) !== undefined;
  }
}

export function createDefaultRegistry(): ProviderRegistry {
  return new ProviderRegistry([
    new TikTokProvider(),
    new InstagramProvider(),
    new YouTubeProvider(),
    new FacebookProvider(),
    new XProvider(),
    new PinterestProvider(),
    new RedditProvider(),
    new SnapchatProvider(),
    new ThreadsProvider(),
    new VimeoProvider(),
    new DailymotionProvider(),
    new TwitchProvider(),
  ]);
}
