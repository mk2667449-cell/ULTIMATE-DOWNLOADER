import { AppError } from '../utils/errors.ts';
import type { ContentType, MediaFormat, MediaInfo, MediaKind } from '../types/index.ts';
import { assertSafeUrl } from './validator.ts';
import type { ParsedLink, RawFormat, RawResolverResult, ResolverSuccess } from './types.ts';

const KINDS: readonly MediaKind[] = ['video', 'audio', 'image'];
const MAX_FORMATS = 40;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;

/** Strictly validates the JSON returned by the external resolver; malformed data is rejected. */
export function parseResolverResponse(json: unknown): RawResolverResult {
  if (!isRecord(json)) throw new AppError('RESOLVER_FAILED', 'resolver returned a non-object');
  if (json['ok'] === false) {
    return { ok: false, error: str(json['error'], 50) ?? 'unknown', ...(str(json['message'], 300) ? { message: str(json['message'], 300) as string } : {}) };
  }
  if (json['ok'] !== true) throw new AppError('RESOLVER_FAILED', 'resolver response missing ok flag');
  const formatsRaw = json['formats'];
  if (!Array.isArray(formatsRaw)) throw new AppError('RESOLVER_FAILED', 'resolver response missing formats');
  const formats: RawFormat[] = [];
  for (const f of formatsRaw.slice(0, 200)) {
    if (!isRecord(f)) continue;
    const kind = str(f['kind'], 10);
    const url = str(f['url'], 2048);
    if (!kind || !url) continue;
    const fmt: RawFormat = { kind, url };
    const id = str(f['id'], 64);
    const quality = str(f['quality'], 30);
    const ext = str(f['ext'], 10);
    const mime = str(f['mime'], 80);
    const height = num(f['height'], 1, 8000);
    const size = num(f['size'], 0, 1e12);
    if (id) fmt.id = id;
    if (quality) fmt.quality = quality;
    if (ext) fmt.ext = ext;
    if (mime) fmt.mime = mime;
    if (height !== undefined) fmt.height = Math.round(height);
    if (size !== undefined) fmt.size = Math.round(size);
    formats.push(fmt);
  }
  const out: ResolverSuccess = { ok: true, formats };
  const title = str(json['title'], 300);
  const author = str(json['author'], 100);
  const thumbnail = str(json['thumbnail'], 2048);
  const duration = num(json['duration'], 0, 86400 * 3);
  const contentType = str(json['contentType'], 20);
  if (title) out.title = title;
  if (author) out.author = author;
  if (thumbnail) out.thumbnail = thumbnail;
  if (duration !== undefined) out.duration = duration;
  if (contentType) out.contentType = contentType;
  return out;
}

function deriveContentType(declared: string | undefined, formats: MediaFormat[]): ContentType {
  const images = formats.filter((f) => f.kind === 'image').length;
  const hasVideo = formats.some((f) => f.kind === 'video');
  const hasAudio = formats.some((f) => f.kind === 'audio');
  if (hasVideo) return 'video';
  if (images > 1) return 'album';
  if (images === 1) return 'image';
  if (hasAudio) return 'audio';
  if (declared === 'video' || declared === 'audio' || declared === 'image' || declared === 'album') return declared;
  return 'unknown';
}

/**
 * Converts the resolver output into MediaInfo. Every media URL must pass the SSRF validator;
 * formats that fail validation are dropped. Throws NO_MEDIA when nothing usable remains.
 */
export function buildMediaInfo(raw: ResolverSuccess, parsed: ParsedLink): MediaInfo {
  const formats: MediaFormat[] = [];
  const seen = new Set<string>();
  for (const f of raw.formats) {
    if (formats.length >= MAX_FORMATS) break;
    if (!KINDS.includes(f.kind as MediaKind)) continue;
    let safe: URL;
    try {
      safe = assertSafeUrl(f.url);
    } catch {
      continue;
    }
    if (seen.has(safe.href)) continue;
    seen.add(safe.href);
    const kind = f.kind as MediaKind;
    const fmt: MediaFormat = { id: f.id ?? `${kind}-${formats.length}`, kind, url: safe.href };
    if (f.quality) fmt.quality = f.quality;
    else if (kind === 'video' && f.height) fmt.quality = `${f.height}p`;
    if (f.height !== undefined && kind === 'video') fmt.height = f.height;
    if (f.ext) fmt.ext = f.ext;
    if (f.size !== undefined) fmt.sizeBytes = f.size;
    if (f.mime) fmt.mime = f.mime;
    formats.push(fmt);
  }
  if (formats.length === 0) throw new AppError('NO_MEDIA', 'resolver returned no usable formats');

  const info: MediaInfo = {
    platform: parsed.platform,
    canonicalUrl: parsed.canonicalUrl,
    contentType: deriveContentType(raw.contentType, formats),
    formats,
  };
  if (raw.title) info.title = raw.title;
  if (raw.author) info.author = raw.author;
  if (raw.duration !== undefined) info.durationSec = raw.duration;
  if (raw.thumbnail) {
    try {
      info.thumbnailUrl = assertSafeUrl(raw.thumbnail).href;
    } catch {
      // unsafe thumbnail is silently dropped
    }
  }
  return info;
}

const byBest = (a: MediaFormat, b: MediaFormat): number =>
  (b.height ?? 0) - (a.height ?? 0) || (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0);

export function pickVideo(info: MediaInfo, height?: number): MediaFormat | undefined {
  const videos = info.formats.filter((f) => f.kind === 'video').sort(byBest);
  if (height !== undefined) {
    const exact = videos.find((f) => f.height === height);
    if (exact) return exact;
  }
  return videos[0];
}

export function pickAudio(info: MediaInfo): MediaFormat | undefined {
  return info.formats.filter((f) => f.kind === 'audio').sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))[0];
}

export function pickImages(info: MediaInfo): MediaFormat[] {
  return info.formats.filter((f) => f.kind === 'image');
}
