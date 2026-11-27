import type { Db } from '../client.ts';

export type BroadcastStatus = 'RUNNING' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
export type RecipientStatus = 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'BLOCKED';

export interface BroadcastRow {
  id: number;
  admin_id: number;
  message_type: string;
  message_content: string;
  status: BroadcastStatus;
  total_targets: number;
  success_count: number;
  failure_count: number;
  blocked_count: number;
  next_run_at: number;
  created_at: number;
  completed_at: number | null;
}

export interface RecipientWithUser {
  id: number;
  user_id: number;
  telegram_id: number;
}

export class BroadcastsRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  get(id: number): Promise<BroadcastRow | null> {
    return this.db.first<BroadcastRow>('SELECT * FROM broadcasts WHERE id = ?', id);
  }

  list(limit: number): Promise<BroadcastRow[]> {
    return this.db.all<BroadcastRow>('SELECT * FROM broadcasts ORDER BY id DESC LIMIT ?', limit);
  }

  running(now: number): Promise<BroadcastRow[]> {
    return this.db.all<BroadcastRow>(
      "SELECT * FROM broadcasts WHERE status = 'RUNNING' AND next_run_at <= ? ORDER BY id",
      now,
    );
  }

  /**
   * Creates the broadcast and its recipient list in one atomic batch.
   * Targets: every user that is not banned and has not blocked the bot.
   */
  async create(
    adminId: number,
    type: string,
    contentJson: string,
    now: number,
  ): Promise<{ id: number; total: number }> {
    const ins = await this.db.run(
      `INSERT INTO broadcasts (admin_id, message_type, message_content, status, created_at)
       VALUES (?, ?, ?, 'RUNNING', ?)`,
      adminId,
      type,
      contentJson,
      now,
    );
    const id = ins.lastId;
    await this.db.batch([
      this.db.stmt(
        `INSERT OR IGNORE INTO broadcast_recipients (broadcast_id, user_id)
         SELECT ?, id FROM users WHERE is_banned = 0 AND bot_blocked = 0`,
        id,
      ),
      this.db.stmt(
        `UPDATE broadcasts SET total_targets = (SELECT COUNT(*) FROM broadcast_recipients WHERE broadcast_id = ?) WHERE id = ?`,
        id,
        id,
      ),
    ]);
    const row = await this.get(id);
    return { id, total: row?.total_targets ?? 0 };
  }

  /**
   * Atomically claims up to `limit` pending recipients (PENDING -> SENDING) and returns them.
   * Claimed rows are never picked again, which guarantees at-most-once delivery per user.
   */
  async claimChunk(broadcastId: number, limit: number): Promise<RecipientWithUser[]> {
    const claimed = await this.db.all<{ id: number; user_id: number }>(
      `UPDATE broadcast_recipients SET status = 'SENDING'
       WHERE id IN (SELECT id FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'PENDING' ORDER BY id LIMIT ?)
       RETURNING id, user_id`,
      broadcastId,
      limit,
    );
    if (claimed.length === 0) return [];
    const users = await this.db.all<{ id: number; telegram_id: number }>(
      `SELECT id, telegram_id FROM users WHERE id IN (${claimed.map(() => '?').join(',')})`,
      ...claimed.map((c) => c.user_id),
    );
    const byId = new Map(users.map((u) => [u.id, u.telegram_id]));
    return claimed
      .map((c) => ({ id: c.id, user_id: c.user_id, telegram_id: byId.get(c.user_id) ?? 0 }))
      .sort((a, b) => a.id - b.id);
  }

  async markRecipients(
    updates: { id: number; status: RecipientStatus; errorCode?: string | null }[],
    now: number,
  ): Promise<void> {
    await this.db.batch(
      updates.map((u) =>
        this.db.stmt(
          'UPDATE broadcast_recipients SET status = ?, error_code = ?, sent_at = ? WHERE id = ?',
          u.status,
          u.errorCode ?? null,
          u.status === 'SENT' ? now : null,
          u.id,
        ),
      ),
    );
  }

  /** Puts claimed-but-unsent recipients back in the queue (used after a Telegram 429). */
  async release(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.run(
      `UPDATE broadcast_recipients SET status = 'PENDING' WHERE status = 'SENDING' AND id IN (${ids.map(() => '?').join(',')})`,
      ...ids,
    );
  }

  async counts(broadcastId: number): Promise<{ pending: number; sending: number; sent: number; failed: number; blocked: number }> {
    const rows = await this.db.all<{ status: RecipientStatus; c: number }>(
      'SELECT status, COUNT(*) AS c FROM broadcast_recipients WHERE broadcast_id = ? GROUP BY status',
      broadcastId,
    );
    const get = (s: RecipientStatus): number => rows.find((r) => r.status === s)?.c ?? 0;
    return { pending: get('PENDING'), sending: get('SENDING'), sent: get('SENT'), failed: get('FAILED'), blocked: get('BLOCKED') };
  }

  async setCounters(id: number, c: { sent: number; failed: number; blocked: number }): Promise<void> {
    await this.db.run(
      'UPDATE broadcasts SET success_count = ?, failure_count = ?, blocked_count = ? WHERE id = ?',
      c.sent,
      c.failed,
      c.blocked,
      id,
    );
  }

  async finish(id: number, status: BroadcastStatus, now: number): Promise<boolean> {
    const r = await this.db.run(
      "UPDATE broadcasts SET status = ?, completed_at = ? WHERE id = ? AND status = 'RUNNING'",
      status,
      now,
      id,
    );
    return r.changes === 1;
  }

  async delayUntil(id: number, ts: number): Promise<void> {
    await this.db.run('UPDATE broadcasts SET next_run_at = ? WHERE id = ?', ts, id);
  }

  /** Recipients stuck in SENDING (worker died mid-chunk) are failed, never re-sent. */
  async failInterrupted(broadcastId: number): Promise<number> {
    const r = await this.db.run(
      "UPDATE broadcast_recipients SET status = 'FAILED', error_code = 'INTERRUPTED' WHERE broadcast_id = ? AND status = 'SENDING'",
      broadcastId,
    );
    return r.changes;
  }
}
