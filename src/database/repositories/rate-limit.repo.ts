import type { Db } from '../client.ts';

export class RateLimitRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** Fixed-window counter. Returns the count within the current window (including this hit). */
  async hit(key: string, windowSec: number, now: number): Promise<{ count: number; windowStart: number }> {
    const row = await this.db.first<{ count: number; window_start: number }>(
      `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN window_start + ? <= ? THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN window_start + ? <= ? THEN ? ELSE window_start END
       RETURNING count, window_start`,
      key,
      now,
      windowSec,
      now,
      windowSec,
      now,
      now,
    );
    return { count: row?.count ?? 1, windowStart: row?.window_start ?? now };
  }

  async purge(olderThan: number): Promise<number> {
    const r = await this.db.run('DELETE FROM rate_limits WHERE window_start < ?', olderThan);
    return r.changes;
  }
}
