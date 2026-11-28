import type { ContentType, MediaInfo, PlatformId } from '../../types/index.ts';
import { AppError } from '../../utils/errors.ts';
import { buildMediaInfo } from '../media.ts';
import type { ParsedLink, ProviderCapabilities, Resolver } from '../types.ts';

export function segments(url: URL): string[] {
  return url.pathname.split('/').filter(Boolean);
}

/**
 * A Provider knows ONE platform: which hosts belong to it, how to recognise and canonicalise its
 * content links, and what the platform can offer. Actual media resolution is delegated to the
 * configured Resolver (Cloudflare Workers cannot run yt-dlp/ffmpeg).
 */
export abstract class BaseProvider {
  abstract readonly id: PlatformId;
  abstract readonly displayName: string;
  /** Registrable domains: both the domain and any subdomain match. */
  abstract readonly hosts: readonly string[];
  readonly shortHosts: readonly string[] = [];
  abstract readonly capabilities: ProviderCapabilities;

  /** Returns a canonical link description, or null when the URL is not a supported content link. */
  abstract parse(url: URL): ParsedLink | null;

  matchesHost(host: string): boolean {
    const h = host.toLowerCase().replace(/\.$/, '');
    return this.hosts.some((d) => h === d || h.endsWith(`.${d}`)) || this.shortHosts.includes(h);
  }

  protected link(canonicalUrl: string, contentId: string, contentType: ContentType, needsExpansion = false): ParsedLink {
    return { platform: this.id, contentId, canonicalUrl, contentType, needsExpansion };
  }

  async resolve(parsed: ParsedLink, resolver: Resolver): Promise<MediaInfo> {
    const raw = await resolver.resolve(parsed.canonicalUrl, this.id);
    if (!raw.ok) {
      switch (raw.error) {
        case 'private':
        case 'login_required':
        case 'drm':
          throw new AppError('CONTENT_PRIVATE', `resolver: ${raw.error}`);
        case 'unavailable':
        case 'not_found':
        case 'removed':
          throw new AppError('CONTENT_UNAVAILABLE', `resolver: ${raw.error}`);
        case 'unsupported':
          throw new AppError('UNSUPPORTED_CONTENT', `resolver: ${raw.error}`);
        case 'no_media':
          throw new AppError('NO_MEDIA', `resolver: ${raw.error}`);
        case 'resolver_error':
          throw new AppError('RESOLVER_FAILED', `resolver temporary error: ${raw.error}`, { retryable: true });
        default:
          throw new AppError('RESOLVER_FAILED', `resolver error: ${raw.error}`);
      }
    }
    return buildMediaInfo(raw, parsed);
  }
}
