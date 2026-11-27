import type { App } from '../app.ts';
import type { SystemLogRow } from '../database/repositories/logs.repo.ts';
import type { TgWebhookInfo } from '../telegram/types.ts';

export interface HealthReport {
  dbOk: boolean;
  dbLatencyMs: number | null;
  webhook: TgWebhookInfo | null;
  webhookError: string | null;
  queues: { download: boolean; broadcast: boolean };
  resolverConfigured: boolean;
  jobs: { running: number; ready: number };
  runningBroadcasts: number;
  lastUpdateAt: number | null;
  recentErrors: SystemLogRow[];
}

export class HealthService {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  /** Lightweight liveness probe used by the public /health endpoint (no secrets, no details). */
  async ping(): Promise<{ ok: boolean; latencyMs: number | null }> {
    const t0 = Date.now();
    try {
      await this.app.db.first('SELECT 1 AS ok');
      return { ok: true, latencyMs: Date.now() - t0 };
    } catch {
      return { ok: false, latencyMs: null };
    }
  }

  async report(): Promise<HealthReport> {
    const ping = await this.ping();
    let webhook: TgWebhookInfo | null = null;
    let webhookError: string | null = null;
    try {
      webhook = await this.app.tg.getWebhookInfo();
    } catch (e) {
      webhookError = e instanceof Error ? e.message.slice(0, 120) : 'unknown';
    }
    const q = async (sql: string): Promise<number> => (await this.app.db.first<{ c: number }>(sql))?.c ?? 0;
    let jobs = { running: 0, ready: 0 };
    let runningBroadcasts = 0;
    let recentErrors: SystemLogRow[] = [];
    let lastUpdateAt: number | null = null;
    if (ping.ok) {
      jobs = {
        running: await q("SELECT COUNT(*) AS c FROM downloads WHERE status IN ('RECEIVED','VALIDATING','PROCESSING','SENDING')"),
        ready: await q("SELECT COUNT(*) AS c FROM downloads WHERE status = 'READY'"),
      };
      runningBroadcasts = await q("SELECT COUNT(*) AS c FROM broadcasts WHERE status = 'RUNNING'");
      recentErrors = await this.app.logs.recentErrors(5);
      lastUpdateAt = await this.app.updates.lastReceivedAt();
    }
    return {
      dbOk: ping.ok,
      dbLatencyMs: ping.latencyMs,
      webhook,
      webhookError,
      queues: { download: Boolean(this.app.env.DOWNLOAD_QUEUE), broadcast: Boolean(this.app.env.BROADCAST_QUEUE) },
      resolverConfigured: this.app.engine.resolverConfigured,
      jobs,
      runningBroadcasts,
      lastUpdateAt,
      recentErrors,
    };
  }
}
