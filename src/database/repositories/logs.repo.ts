import type { Db } from '../client.ts';
import type { LogLevel } from '../../utils/logger.ts';

export interface SystemLogRow {
  id: number;
  level: LogLevel;
  event: string;
  details: string | null;
  created_at: number;
}

export class LogsRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async insert(level: LogLevel, event: string, details: string | null, now: number): Promise<void> {
    await this.db.run('INSERT INTO system_logs (level, event, details, created_at) VALUES (?, ?, ?, ?)', level, event, details, now);
  }

  recentErrors(limit: number): Promise<SystemLogRow[]> {
    return this.db.all<SystemLogRow>(
      "SELECT * FROM system_logs WHERE level IN ('error','warn') ORDER BY id DESC LIMIT ?",
      limit,
    );
  }

  async purgeOlderThan(ts: number): Promise<number> {
    const r = await this.db.run('DELETE FROM system_logs WHERE created_at < ?', ts);
    return r.changes;
  }
}
