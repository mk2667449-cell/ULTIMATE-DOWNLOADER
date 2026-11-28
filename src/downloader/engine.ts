import type { CacheRepo } from '../database/repositories/cache.repo.ts';
import type { MediaInfo, PlatformId } from '../types/index.ts';
import { AppError } from '../utils/errors.ts';
import { sha256Hex } from '../utils/crypto.ts';
import { detect } from './detector.ts';
import type { Detection } from './detector.ts';
import type { BaseProvider } from './providers/base.provider.ts';
import type { ProviderRegistry } from './providers/index.ts';
import type { Resolver, ResolverDiagnosis } from './types.ts';
import { expandRedirects } from './validator.ts';

export interface EngineOptions {
  registry: ProviderRegistry;
  resolver: Resolver;
  fetchImpl: typeof fetch;
  cache: CacheRepo;
  now: () => number;
  isPlatformEnabled: (id: PlatformId) => Promise<boolean>;
  cacheTtlSec?: number;
}

export interface PreparedLink {
  provider: BaseProvider;
  detection: Detection;
}

/**
 * The download engine is independent of Telegram: link in, MediaInfo out.
 * Steps: validate+detect -> (expand short link) -> platform enabled? -> cache -> resolve.
 */
export class DownloadEngine {
  private readonly o: EngineOptions;

  constructor(options: EngineOptions) {
    this.o = options;
  }

  get registry(): ProviderRegistry {
    return this.o.registry;
  }

  get resolverConfigured(): boolean {
    return this.o.resolver.configured;
  }

  /** Best-effort wake-up of a sleeping resolver host. */
  async wakeResolver(): Promise<void> {
    await this.o.resolver.wake?.();
  }

  async diagnoseResolver(): Promise<ResolverDiagnosis | null> {
    return (await this.o.resolver.diagnose?.()) ?? null;
  }

  detect(rawUrl: string): Detection {
    return detect(this.o.registry, rawUrl);
  }

  async prepare(rawUrl: string): Promise<PreparedLink> {
    let detection = this.detect(rawUrl);
    if (detection.parsed.needsExpansion) {
      const expanded = await expandRedirects(detection.url, this.o.fetchImpl, (h) => this.o.registry.isKnownHost(h), {
        isFinal: (u) => {
          const p = this.o.registry.findByHost(u.hostname)?.parse(u);
          return p !== null && p !== undefined && !p.needsExpansion;
        },
      });
      const again = detect(this.o.registry, expanded.href);
      if (again.provider.id !== detection.provider.id || again.parsed.needsExpansion) {
        throw new AppError('UNSUPPORTED_CONTENT', 'short link did not resolve to a supported content link');
      }
      detection = again;
    }
    const provider = detection.provider;
    if (!(await this.o.isPlatformEnabled(provider.id))) throw new AppError('PLATFORM_DISABLED', `${provider.id} disabled`);
    return { provider, detection };
  }

  async resolve(prepared: PreparedLink): Promise<{ info: MediaInfo; fromCache: boolean }> {
    const { provider, detection } = prepared;
    const key = `meta:${await sha256Hex(detection.parsed.canonicalUrl)}`;
    const now = this.o.now();
    const cached = await this.o.cache.get(key, now);
    if (cached) {
      try {
        return { info: JSON.parse(cached) as MediaInfo, fromCache: true };
      } catch {
        // corrupted cache entry: fall through and re-resolve
      }
    }
    const info = await provider.resolve(detection.parsed, this.o.resolver);
    await this.o.cache.put(key, JSON.stringify(info), now + (this.o.cacheTtlSec ?? 600));
    return { info, fromCache: false };
  }

  async analyze(rawUrl: string): Promise<{ provider: BaseProvider; info: MediaInfo; fromCache: boolean }> {
    const prepared = await this.prepare(rawUrl);
    const { info, fromCache } = await this.resolve(prepared);
    return { provider: prepared.provider, info, fromCache };
  }
}
