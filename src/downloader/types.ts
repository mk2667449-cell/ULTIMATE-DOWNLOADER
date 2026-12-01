import type { ContentType, MediaInfo, PlatformId } from '../types/index.ts';

export interface ProviderCapabilities {
  video: boolean;
  audio: boolean;
  images: boolean;
  albums: boolean;
}

export interface ParsedLink {
  platform: PlatformId;
  contentId: string;
  canonicalUrl: string;
  contentType: ContentType;
  /** True for short links (vm.tiktok.com, pin.it …) that must be expanded before parsing again. */
  needsExpansion: boolean;
}

export interface RawFormat {
  id?: string;
  kind: string;
  url: string;
  quality?: string;
  height?: number;
  ext?: string;
  size?: number;
  mime?: string;
}

export interface ResolverSuccess {
  ok: true;
  title?: string;
  author?: string;
  thumbnail?: string;
  duration?: number;
  contentType?: string;
  formats: RawFormat[];
}
export interface ResolverFailure {
  ok: false;
  error: string;
  message?: string;
}
export type RawResolverResult = ResolverSuccess | ResolverFailure;

/** The external media-resolution service. See docs/PROVIDERS.md for the HTTP contract. */
export interface Resolver {
  readonly configured: boolean;
  resolve(url: string, platform: PlatformId): Promise<RawResolverResult>;
  /** Fetches and normalizes a bounded TikTok/X video through the resolver network. */
  downloadMedia?(sourceUrl: string, formatId: string, maxBytes: number, platform?: PlatformId): Promise<Blob>;
  /** Wakes a sleeping resolver host (best effort). */
  wake?(): Promise<void>;
  /** Checks resolver reachability for the admin diagnostic. */
  diagnose?(): Promise<ResolverDiagnosis>;
}

export interface ResolverDiagnosis {
  configured: boolean;
  host: string | null;
  healthStatus: number | null;
  healthMs: number | null;
  authStatus: number | null;
  authMs: number | null;
  authError: string | null;
  error: string | null;
}

export type { MediaInfo };
