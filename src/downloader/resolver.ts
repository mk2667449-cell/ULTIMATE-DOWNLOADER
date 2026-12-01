import { AppError } from '../utils/errors.ts';
import type { PlatformId } from '../types/index.ts';
import type { RawResolverResult, Resolver, ResolverDiagnosis } from './types.ts';
import { parseResolverResponse } from './media.ts';
import { readTextLimited } from './validator.ts';

export interface HttpResolverOptions {
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  fetchImpl: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const COLD_STATUSES = new Set([502, 503, 504, 521, 522, 523, 524]);

/**
 * Talks to an external media-resolution service over HTTPS.
 * Request:  POST {baseUrl}/resolve   { "url": "...", "platform": "tiktok" }   (Authorization: Bearer <key>)
 * Response: see docs/PROVIDERS.md. Retries once on network errors / 5xx.
 */
export class HttpResolver implements Resolver {
  readonly configured: boolean;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: HttpResolverOptions) {
    const base = (opts.baseUrl ?? '').trim().replace(/\/+$/, '');
    this.baseUrl = base;
    this.configured = base.startsWith('https://');
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetchImpl;
    this.timeoutMs = opts.timeoutMs ?? 20_000;

    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private headers(json: boolean): Record<string, string> {
    return {
      Accept: 'application/json',
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}`, 'X-API-Key': this.apiKey } : {}),
    };
  }

  /** Best-effort ping used to wake free-tier hosts. */
  async wake(): Promise<void> {
    if (!this.configured) return;
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/health`, {
        method: 'GET',
        headers: this.headers(false),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      void res.body?.cancel().catch(() => undefined);
    } catch {
      // best effort; the next scheduled retry will check again
    }
  }

  async diagnose(): Promise<ResolverDiagnosis> {
    if (!this.configured) {
      return { configured: false, host: null, healthStatus: null, healthMs: null, authStatus: null, authMs: null, authError: null, error: 'PROVIDER_API_URL غير مضبوط أو لا يبدأ بـ https://' };
    }
    const host = new URL(this.baseUrl).host;
    const started = Date.now();
    let healthStatus: number | null = null;
    let healthMs: number | null = null;
    let authStatus: number | null = null;
    let authMs: number | null = null;
    let error: string | null = null;
    let authError: string | null = null;
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/health`, {
        method: 'GET',
        headers: this.headers(false),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      healthStatus = res.status;
      healthMs = Date.now() - started;
      void res.body?.cancel().catch(() => undefined);
    } catch (e) {
      healthMs = Date.now() - started;
      error = e instanceof Error ? e.name : 'network error';
      return { configured: true, host, healthStatus, healthMs, authStatus, authMs, authError, error };
    }
    const authStarted = Date.now();
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/auth-check`, {
        method: 'GET',
        headers: this.headers(false),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      authStatus = res.status;
      authMs = Date.now() - authStarted;
      void res.body?.cancel().catch(() => undefined);
      if (res.status === 401 || res.status === 403) authError = 'مفتاح Cloudflare لا يطابق مفتاح Resolver في Render.';
      else if (res.status === 503) authError = 'RESOLVER_API_KEY غير مضبوط أو أقصر من 32 حرفًا في Render.';
      else if (res.status === 404) authError = 'خدمة Resolver قديمة؛ لم يتم نشر مسار /auth-check بعد.';
    } catch (e) {
      authMs = Date.now() - authStarted;
      authError = e instanceof Error ? e.name : 'network error';
    }
    return { configured: true, host, healthStatus, healthMs, authStatus, authMs, authError, error };
  }

  async downloadMedia(sourceUrl: string, formatId: string, maxBytes: number, platform: PlatformId = 'tiktok'): Promise<Blob> {
    if (!this.configured) throw new AppError('RESOLVER_NOT_CONFIGURED', 'resolver is not configured');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > 100 * 1024 * 1024) {
      throw new AppError('FILE_TOO_LARGE', 'invalid media size limit');
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/download`, {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify({ source_url: sourceUrl, format_id: formatId, platform, max_bytes: maxBytes }),
        // X media remuxing/re-encoding runs in the Resolver; allow it a bounded
        // 180 seconds. Keep the existing timeout unchanged for TikTok and other callers.
        signal: AbortSignal.timeout(platform === 'x' ? 180_000 : Math.max(this.timeoutMs, 60_000)),
      });
    } catch (e) {
      throw new AppError('SEND_FAILED', 'resolver media proxy request failed', { cause: e, retryable: true });
    }
    if (res.status === 413) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('FILE_TOO_LARGE', 'media exceeds configured size limit');
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('SEND_FAILED', `resolver media proxy status ${res.status}`, { retryable: res.status >= 500 });
    }
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('FILE_TOO_LARGE', 'resolver media response exceeds limit');
    }
    const reader = res.body?.getReader();
    if (!reader) throw new AppError('SEND_FAILED', 'resolver returned an empty media response');
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppError('FILE_TOO_LARGE', 'resolver media response exceeded limit');
      }
      chunks.push(value);
    }
    if (!total) throw new AppError('SEND_FAILED', 'resolver returned an empty media response');
    return new Blob(chunks as BlobPart[], { type: res.headers.get('content-type') ?? 'application/octet-stream' });
  }

  async resolve(url: string, platform: PlatformId): Promise<RawResolverResult> {
    if (!this.configured) throw new AppError('RESOLVER_NOT_CONFIGURED', 'PROVIDER_API_URL is missing or not https');
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once(url, platform);
      } catch (e) {
        if (e instanceof AppError && e.retryable && attempt === 0) {
          await this.sleep(400);
          continue;
        }
        throw e;
      }
    }
  }

  private async once(url: string, platform: PlatformId): Promise<RawResolverResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/resolve`, {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify({ url, platform }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new AppError(timeout ? 'RESOLVER_TIMEOUT' : 'RESOLVER_FAILED', 'resolver request failed', { retryable: true, cause: e });
    }
    if (COLD_STATUSES.has(res.status)) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_FAILED', `resolver status ${res.status} (service may be asleep)`, { retryable: true });
    }
    if (res.status === 401 || res.status === 403) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_AUTH', `resolver rejected the API key (status ${res.status})`);
    }
    if (res.status === 429) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_BUSY', 'resolver rate limited');
    }
    if (res.status >= 500) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_FAILED', `resolver status ${res.status}`, { retryable: true });
    }
    const text = await readTextLimited(res, MAX_RESPONSE_BYTES);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const structured = typeof json === 'object' && json !== null && 'ok' in (json as Record<string, unknown>);
    if (res.status === 404 && !structured) {
      throw new AppError('RESOLVER_MISCONFIGURED', 'resolver endpoint returned 404 without a structured JSON body: check PROVIDER_API_URL');
    }
    if (!res.ok && !structured) {
      throw new AppError(res.status === 410 || res.status === 451 ? 'CONTENT_UNAVAILABLE' : 'RESOLVER_FAILED', `resolver status ${res.status}`);
    }
    if (json === undefined) throw new AppError('RESOLVER_FAILED', 'resolver returned invalid JSON');
    return parseResolverResponse(json);
  }
}
