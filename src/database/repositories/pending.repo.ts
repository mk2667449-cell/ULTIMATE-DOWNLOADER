import type { Db } from '../client.ts';

export interface PendingRow {
  user_id: number;
  chat_id: number;
  url: string;
  created_at: number;
  expires_at: number;
}

/** A link a user sent before completing the forced subscription; resumed after verification. */
export class PendingRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async save(userId: number, chatId: number, url: string, now: number, expiresAt: number): Promise<void> {
    await this.db.run(
      `INSERT INTO pending_requests (user_id, chat_id, url, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET chat_id = excluded.chat_id, url = excluded.url,
         created_at = excluded.created_at, expires_at = excluded.expires_at`,
      userId,
      chatId,
      url,
      now,
      expiresAt,
    );
  }

  /** Returns and deletes the pending request in one statement (cannot be resumed twice). */
  async take(userId: number, now: number): Promise<PendingRow | null> {
    const rows = await this.db.all<PendingRow>('DELETE FROM pending_requests WHERE user_id = ? RETURNING *', userId);
    const row = rows[0];
    return row && row.expires_at > now ? row : null;
  }

  async purge(now: number): Promise<number> {
    const r = await this.db.run('DELETE FROM pending_requests WHERE expires_at <= ?', now);
    return r.changes;
  }
}
