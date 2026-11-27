import type { App } from '../app.ts';

export interface PeriodStats {
  newUsers: number;
  activeUsers: number;
  total: number;
  ok: number;
  failed: number;
  successRate: number | null;
  avgMs: number | null;
  platforms: { platform: string; c: number }[];
  topUsers: { telegram_id: number; username: string | null; c: number }[];
}

export interface Overview {
  totalUsers: number;
  active24h: number;
  newToday: number;
  totalDownloads: number;
  ok: number;
  failed: number;
  banned: number;
  concurrent: number;
  topPlatforms: { platform: string; c: number }[];
}

const DAY = 86400;

export class StatisticsService {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  private async scalar(sql: string, ...params: (string | number)[]): Promise<number> {
    const r = await this.app.db.first<{ c: number | null }>(sql, ...params);
    return r?.c ?? 0;
  }

  async overview(): Promise<Overview> {
    const now = this.app.now();
    const startOfDay = now - (now % DAY);
    return {
      totalUsers: await this.scalar('SELECT COUNT(*) AS c FROM users'),
      active24h: await this.scalar('SELECT COUNT(*) AS c FROM users WHERE last_active_at >= ?', now - DAY),
      newToday: await this.scalar('SELECT COUNT(*) AS c FROM users WHERE created_at >= ?', startOfDay),
      totalDownloads: await this.scalar('SELECT COUNT(*) AS c FROM downloads'),
      ok: await this.scalar("SELECT COUNT(*) AS c FROM downloads WHERE status = 'COMPLETED'"),
      failed: await this.scalar("SELECT COUNT(*) AS c FROM downloads WHERE status = 'FAILED'"),
      banned: await this.scalar('SELECT COUNT(*) AS c FROM users WHERE is_banned = 1'),
      concurrent: await this.scalar("SELECT COUNT(*) AS c FROM downloads WHERE status IN ('RECEIVED','VALIDATING','PROCESSING','SENDING')"),
      topPlatforms: await this.app.db.all<{ platform: string; c: number }>(
        "SELECT platform, COUNT(*) AS c FROM downloads WHERE platform IS NOT NULL GROUP BY platform ORDER BY c DESC, platform LIMIT 5",
      ),
    };
  }

  /** `days` = rolling window length; null = all time. */
  async period(days: number | null): Promise<PeriodStats> {
    const since = days === null ? 0 : this.app.now() - days * DAY;
    const newUsers = await this.scalar('SELECT COUNT(*) AS c FROM users WHERE created_at >= ?', since);
    const activeUsers = await this.scalar('SELECT COUNT(*) AS c FROM users WHERE last_active_at >= ?', since);
    const total = await this.scalar('SELECT COUNT(*) AS c FROM downloads WHERE created_at >= ?', since);
    const ok = await this.scalar("SELECT COUNT(*) AS c FROM downloads WHERE created_at >= ? AND status = 'COMPLETED'", since);
    const failed = await this.scalar("SELECT COUNT(*) AS c FROM downloads WHERE created_at >= ? AND status = 'FAILED'", since);
    const finished = ok + failed;
    const avg = await this.app.db.first<{ a: number | null }>(
      'SELECT AVG(processing_ms) AS a FROM downloads WHERE created_at >= ? AND processing_ms IS NOT NULL',
      since,
    );
    return {
      newUsers,
      activeUsers,
      total,
      ok,
      failed,
      successRate: finished === 0 ? null : Math.round((ok / finished) * 1000) / 10,
      avgMs: avg?.a === null || avg?.a === undefined ? null : Math.round(avg.a),
      platforms: await this.app.db.all<{ platform: string; c: number }>(
        'SELECT platform, COUNT(*) AS c FROM downloads WHERE created_at >= ? AND platform IS NOT NULL GROUP BY platform ORDER BY c DESC, platform LIMIT 12',
        since,
      ),
      topUsers: await this.app.db.all<{ telegram_id: number; username: string | null; c: number }>(
        `SELECT u.telegram_id AS telegram_id, u.username AS username, COUNT(*) AS c
         FROM downloads d JOIN users u ON u.id = d.user_id WHERE d.created_at >= ?
         GROUP BY d.user_id ORDER BY c DESC, u.id LIMIT 5`,
        since,
      ),
    };
  }

  /** New users per UTC day for the last `days` days (oldest first, zero-filled). */
  async growth(days: number): Promise<{ day: string; c: number }[]> {
    const now = this.app.now();
    const since = now - (days - 1) * DAY - (now % DAY);
    const rows = await this.app.db.all<{ day: string; c: number }>(
      "SELECT date(created_at, 'unixepoch') AS day, COUNT(*) AS c FROM users WHERE created_at >= ? GROUP BY day",
      since,
    );
    const map = new Map(rows.map((r) => [r.day, r.c]));
    const out: { day: string; c: number }[] = [];
    for (let i = 0; i < days; i++) {
      const day = new Date((since + i * DAY) * 1000).toISOString().slice(0, 10);
      out.push({ day, c: map.get(day) ?? 0 });
    }
    return out;
  }

  async userStats(userId: number): Promise<{ total: number; ok: number; failed: number; topPlatform: string | null; firstAt: number | null }> {
    const total = await this.scalar('SELECT COUNT(*) AS c FROM downloads WHERE user_id = ?', userId);
    const ok = await this.scalar("SELECT COUNT(*) AS c FROM downloads WHERE user_id = ? AND status = 'COMPLETED'", userId);
    const failed = await this.scalar("SELECT COUNT(*) AS c FROM downloads WHERE user_id = ? AND status = 'FAILED'", userId);
    const top = await this.app.db.first<{ platform: string }>(
      'SELECT platform FROM downloads WHERE user_id = ? AND platform IS NOT NULL GROUP BY platform ORDER BY COUNT(*) DESC LIMIT 1',
      userId,
    );
    const first = await this.app.db.first<{ m: number | null }>('SELECT MIN(created_at) AS m FROM downloads WHERE user_id = ?', userId);
    return { total, ok, failed, topPlatform: top?.platform ?? null, firstAt: first?.m ?? null };
  }
}
