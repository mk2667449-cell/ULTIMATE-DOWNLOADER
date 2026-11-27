import type { Db } from '../client.ts';

export class CacheRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async get(key: string, now: number): Promise<string | null> {
    const r = await this.db.first<{ metadata: string }>(
      'SELECT metadata FROM download_cache WHERE cache_key = ? AND expires_at > ?',
      key,
      now,
    );
    return r?.metadata ?? null;
  }

  async put(key: string, metadata: string, expiresAt: number): Promise<void> {
    await this.db.run(
      `INSERT INTO download_cache (cache_key, metadata, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET metadata = excluded.metadata, expires_at = excluded.expires_at`,
      key,
      metadata,
      expiresAt,
    );
  }

  async purge(now: number): Promise<number> {
    const r = await this.db.run('DELETE FROM download_cache WHERE expires_at <= ?', now);
    return r.changes;
  }
}
