import type { Db } from '../client.ts';

export class SettingsRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async getAll(): Promise<Map<string, string>> {
    const rows = await this.db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  async set(key: string, value: string, now: number): Promise<void> {
    await this.db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key,
      value,
      now,
    );
  }

  async delete(key: string): Promise<void> {
    await this.db.run('DELETE FROM settings WHERE key = ?', key);
  }
}
