import type { Db } from '../client.ts';

export interface AdminStateRow {
  telegram_id: number;
  state: string;
  data: string | null;
  updated_at: number;
}

/** Conversation state for multi-step admin actions (e.g. "waiting for channel id"). */
export class AdminStateRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  get(telegramId: number): Promise<AdminStateRow | null> {
    return this.db.first<AdminStateRow>('SELECT * FROM admin_state WHERE telegram_id = ?', telegramId);
  }

  async set(telegramId: number, state: string, data: unknown, now: number): Promise<void> {
    await this.db.run(
      `INSERT INTO admin_state (telegram_id, state, data, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(telegram_id) DO UPDATE SET state = excluded.state, data = excluded.data, updated_at = excluded.updated_at`,
      telegramId,
      state,
      data === undefined ? null : JSON.stringify(data),
      now,
    );
  }

  async clear(telegramId: number): Promise<void> {
    await this.db.run('DELETE FROM admin_state WHERE telegram_id = ?', telegramId);
  }

  async purge(olderThan: number): Promise<number> {
    const r = await this.db.run('DELETE FROM admin_state WHERE updated_at < ?', olderThan);
    return r.changes;
  }
}
