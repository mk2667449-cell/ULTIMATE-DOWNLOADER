import { AppError } from '../utils/errors.ts';
import type { PlatformId } from '../types/index.ts';
import type { RawResolverResult, Resolver } from './types.ts';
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
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({ url, platform }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new AppError(timeout ? 'RESOLVER_TIMEOUT' : 'RESOLVER_FAILED', 'resolver request failed', { retryable: true, cause: e });
    }
    if (res.status === 404 || res.status === 410 || res.status === 451) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('CONTENT_UNAVAILABLE', `resolver status ${res.status}`);
    }
    if (res.status === 429) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_BUSY', 'resolver rate limited');
    }
    if (res.status >= 500) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_FAILED', `resolver status ${res.status}`, { retryable: true });
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      throw new AppError('RESOLVER_FAILED', `resolver status ${res.status}`);
    }
    const text = await readTextLimited(res, MAX_RESPONSE_BYTES);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AppError('RESOLVER_FAILED', 'resolver returned invalid JSON');
    }
    return parseResolverResponse(json);
  }
}
