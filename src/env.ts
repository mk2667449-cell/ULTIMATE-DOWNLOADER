import type { BroadcastQueueMessage, DownloadQueueMessage } from './types/index.ts';

/**
 * Worker bindings and secrets. Secrets are set with `wrangler secret put`; never commit them.
 */
export interface Env {
  DB: D1Database;
  DOWNLOAD_QUEUE?: Queue<DownloadQueueMessage>;
  BROADCAST_QUEUE?: Queue<BroadcastQueueMessage>;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  OWNER_ID: string;
  PROVIDER_API_URL?: string;
  PROVIDER_API_KEY?: string;
  /** Resolver-side key name; preferred when both aliases are present. */
  RESOLVER_API_KEY?: string;
  APP_VERSION?: string;
  /** Comma-separated platform ids that are switched off with a "coming soon" reply (e.g. "x,youtube"). */
  COMING_SOON_PLATFORMS?: string;
}
