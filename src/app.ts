import { SettingsService, parsePlatformList } from './config/settings.ts';
import { Db } from './database/client.ts';
import { AdminStateRepo } from './database/repositories/admin-state.repo.ts';
import { AdminsRepo } from './database/repositories/admins.repo.ts';
import { BroadcastsRepo } from './database/repositories/broadcasts.repo.ts';
import { CacheRepo } from './database/repositories/cache.repo.ts';
import { ChannelsRepo } from './database/repositories/channels.repo.ts';
import { DownloadsRepo } from './database/repositories/downloads.repo.ts';
import { LogsRepo } from './database/repositories/logs.repo.ts';
import { PendingRepo } from './database/repositories/pending.repo.ts';
import { RateLimitRepo } from './database/repositories/rate-limit.repo.ts';
import { SettingsRepo } from './database/repositories/settings.repo.ts';
import { UpdatesRepo } from './database/repositories/updates.repo.ts';
import { UsersRepo } from './database/repositories/users.repo.ts';
import { DownloadEngine } from './downloader/engine.ts';
import { createDefaultRegistry } from './downloader/providers/index.ts';
import { HttpResolver } from './downloader/resolver.ts';
import type { Resolver } from './downloader/types.ts';
import type { Env } from './env.ts';
import { DEFAULT_ERROR_MESSAGES, interpolate } from './i18n/ar.ts';
import { runBroadcastMessage } from './queues/broadcast.queue.ts';
import { runDownloadMessage } from './queues/download.queue.ts';
import { RbacService } from './services/admin.service.ts';
import { BroadcastService } from './services/broadcast.service.ts';
import { DownloadService } from './services/download.service.ts';
import { HealthService } from './services/health.service.ts';
import { StatisticsService } from './services/statistics.service.ts';
import { SubscriptionService } from './services/subscription.service.ts';
import { UserService } from './services/user.service.ts';
import { TelegramClient } from './telegram/api.ts';
import type { TelegramApi } from './telegram/api.ts';
import type { BroadcastQueueMessage, DownloadQueueMessage } from './types/index.ts';
import { AppError, toAppError } from './utils/errors.ts';
import { escapeHtml } from './utils/html.ts';
import { Logger } from './utils/logger.ts';
import { nowSec } from './utils/validation.ts';

export interface AppOverrides {
  tg?: TelegramApi;
  fetch?: typeof fetch;
  resolver?: Resolver;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  quietLogs?: boolean;
}

/**
 * Per-request composition root. Everything is created from `env` (or test overrides),
 * so no module keeps global mutable state between requests.
 */
export class App {
  readonly env: Env;
  readonly db: Db;
  readonly tg: TelegramApi;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly logger: Logger;
  readonly settings: SettingsService;
  readonly engine: DownloadEngine;
  readonly resolver: Resolver;

  readonly users: UsersRepo;
  readonly admins: AdminsRepo;
  readonly channels: ChannelsRepo;
  readonly downloads: DownloadsRepo;
  readonly broadcasts: BroadcastsRepo;
  readonly cache: CacheRepo;
  readonly pending: PendingRepo;
  readonly adminState: AdminStateRepo;
  readonly rateLimits: RateLimitRepo;
  readonly updates: UpdatesRepo;
  readonly logs: LogsRepo;

  readonly rbac: RbacService;
  readonly accounts: UserService;
  readonly subscription: SubscriptionService;
  readonly download: DownloadService;
  readonly broadcast: BroadcastService;
  readonly stats: StatisticsService;
  readonly health: HealthService;

  private readonly execCtx: ExecutionContext | undefined;
  private readonly inflight = new Set<Promise<unknown>>();

  constructor(env: Env, execCtx?: ExecutionContext, overrides: AppOverrides = {}) {
    this.env = env;
    this.execCtx = execCtx;
    this.now = overrides.now ?? nowSec;
    this.sleep = overrides.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    // Wrapped so `fetch` is never invoked with a foreign `this` (Workers throws "Illegal invocation").
    this.fetchImpl = overrides.fetch ?? ((input, init) => fetch(input, init));
    this.db = new Db(env.DB);

    this.users = new UsersRepo(this.db);
    this.admins = new AdminsRepo(this.db);
    this.channels = new ChannelsRepo(this.db);
    this.downloads = new DownloadsRepo(this.db);
    this.broadcasts = new BroadcastsRepo(this.db);
    this.cache = new CacheRepo(this.db);
    this.pending = new PendingRepo(this.db);
    this.adminState = new AdminStateRepo(this.db);
    this.rateLimits = new RateLimitRepo(this.db);
    this.updates = new UpdatesRepo(this.db);
    this.logs = new LogsRepo(this.db);

    this.logger = new Logger((level, event, details) => this.logs.insert(level, event, details, this.now()), overrides.quietLogs ?? false);
    this.settings = new SettingsService(new SettingsRepo(this.db), this.now, parsePlatformList(env.COMING_SOON_PLATFORMS));
    this.tg = overrides.tg ?? new TelegramClient(env.TELEGRAM_BOT_TOKEN, this.fetchImpl);

    this.resolver = overrides.resolver ?? new HttpResolver({ baseUrl: env.PROVIDER_API_URL, apiKey: env.PROVIDER_API_KEY, fetchImpl: this.fetchImpl });
    this.engine = new DownloadEngine({
      registry: createDefaultRegistry(),
      resolver: this.resolver,
      fetchImpl: this.fetchImpl,
      cache: this.cache,
      now: this.now,
      isPlatformEnabled: (id) => this.settings.isPlatformEnabled(id),
    });

    this.rbac = new RbacService(this);
    this.accounts = new UserService(this);
    this.subscription = new SubscriptionService(this);
    this.download = new DownloadService(this);
    this.broadcast = new BroadcastService(this);
    this.stats = new StatisticsService(this);
    this.health = new HealthService(this);
  }

  /** Runs work after the response was sent (and keeps it tracked so tests can await it). */
  waitUntil(promise: Promise<unknown>): void {
    const guarded = promise.catch((e: unknown) => this.logger.error('background.failed', { error: e instanceof Error ? e : String(e) }));
    this.inflight.add(guarded);
    void guarded.finally(() => this.inflight.delete(guarded));
    this.execCtx?.waitUntil(guarded);
  }

  /** Awaits every background task (including tasks they spawn). Used by tests and by the cron handler. */
  async settle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all([...this.inflight]);
  }

  enqueueDownload(msg: DownloadQueueMessage): void {
    const queue = this.env.DOWNLOAD_QUEUE;
    if (queue) this.waitUntil(queue.send(msg));
    else this.waitUntil(runDownloadMessage(this, msg));
  }

  enqueueBroadcast(msg: BroadcastQueueMessage, delaySeconds = 0): void {
    const queue = this.env.BROADCAST_QUEUE;
    if (queue) this.waitUntil(queue.send(msg, delaySeconds > 0 ? { delaySeconds } : undefined));
    else this.waitUntil(runBroadcastMessage(this, msg));
  }

  /** Plain-text error message: admin override first, Arabic default otherwise (for alerts / callback answers). */
  async errorPlain(err: AppError): Promise<string> {
    const override = await this.settings.getErrorOverride(err.code);
    return interpolate(override ?? DEFAULT_ERROR_MESSAGES[err.code], err.params);
  }

  /** HTML-safe variant of {@link errorPlain} for messages sent with parse_mode=HTML. */
  async errorText(err: AppError): Promise<string> {
    return escapeHtml(await this.errorPlain(err));
  }

  /** Replies with the proper Arabic message; unexpected errors are logged and shown generically. */
  async replyError(chatId: number, error: unknown): Promise<void> {
    const err = toAppError(error);
    if (err.code === 'INTERNAL') await this.logger.error('request.failed', { message: err.message });
    await this.tg.sendMessage(chatId, await this.errorText(err), { parseMode: 'HTML' }).catch(() => undefined);
  }

  /** Sends an alert to the owner, at most once per `throttleSec` for the same key. */
  async notifyOwner(key: string, htmlText: string, throttleSec = 6 * 3600): Promise<void> {
    const ownerId = Number((this.env.OWNER_ID ?? '').trim());
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0) return;
    const last = Number(await this.settings.getInternal(`alert_${key}`)) || 0;
    if (this.now() - last < throttleSec) return;
    await this.settings.setInternal(`alert_${key}`, String(this.now()));
    await this.tg.sendMessage(ownerId, htmlText, { parseMode: 'HTML' }).catch(() => undefined);
  }
}
