import type { Db } from '../client.ts';

/** Telegram may redeliver an update; this table guarantees each update_id is processed once. */
export class UpdatesRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** Returns true if the update is new (and records it), false if it was already seen. */
  async markProcessed(updateId: number, now: number): Promise<boolean> {
    const r = await this.db.run('INSERT OR IGNORE INTO processed_updates (update_id, received_at) VALUES (?, ?)', updateId, now);
    return r.changes === 1;
  }

  async lastReceivedAt(): Promise<number | null> {
    const r = await this.db.first<{ m: number | null }>('SELECT MAX(received_at) AS m FROM processed_updates');
    return r?.m ?? null;
  }

  async purge(olderThan: number): Promise<number> {
    const r = await this.db.run('DELETE FROM processed_updates WHERE received_at < ?', olderThan);
    return r.changes;
  }
}
