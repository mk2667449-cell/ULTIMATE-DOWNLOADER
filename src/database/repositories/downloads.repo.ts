import type { Db } from '../client.ts';
import { isUniqueViolation } from '../client.ts';
import type { JobStatus } from '../../types/index.ts';
import { ACTIVE_STATUSES, RUNNING_STATUSES } from '../../types/index.ts';

export interface DownloadRow {
  id: number;
  user_id: number;
  chat_id: number;
  status_message_id: number | null;
  platform: string | null;
  source_url: string;
  media_type: string | null;
  status: JobStatus;
  metadata: string | null;
  selected_format: string | null;
  file_size: number | null;
  error_code: string | null;
  attempts: number;
  processing_ms: number | null;
  dedupe_key: string;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
  expires_at: number;
}

export interface DownloadLogRow extends DownloadRow {
  telegram_id: number;
  username: string | null;
}

export interface LogFilter {
  userId?: number;
  status?: 'all' | 'ok' | 'fail';
  platform?: string;
  sinceSec?: number;
}

type UpdatableField =
  | 'status_message_id'
  | 'platform'
  | 'source_url'
  | 'media_type'
  | 'metadata'
  | 'selected_format'
  | 'file_size'
  | 'error_code'
  | 'processing_ms'
  | 'completed_at'
  | 'expires_at';

const UPDATABLE: ReadonlySet<string> = new Set<UpdatableField>([
  'status_message_id',
  'platform',
  'source_url',
  'media_type',
  'metadata',
  'selected_format',
  'file_size',
  'error_code',
  'processing_ms',
  'completed_at',
  'expires_at',
]);

const inList = (items: readonly string[]): string => items.map(() => '?').join(',');

export class DownloadsRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  get(id: number): Promise<DownloadRow | null> {
    return this.db.first<DownloadRow>('SELECT * FROM downloads WHERE id = ?', id);
  }

  /** Returns the new id, or null when an identical in-flight job already exists. */
  async create(
    d: { userId: number; chatId: number; sourceUrl: string; platform?: string | null; dedupeKey: string },
    now: number,
    expiresAt: number,
  ): Promise<number | null> {
    try {
      const r = await this.db.run(
        `INSERT INTO downloads (user_id, chat_id, platform, source_url, status, dedupe_key, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, 'RECEIVED', ?, ?, ?, ?)`,
        d.userId,
        d.chatId,
        d.platform ?? null,
        d.sourceUrl,
        d.dedupeKey,
        now,
        now,
        expiresAt,
      );
      return r.lastId;
    } catch (e) {
      if (isUniqueViolation(e)) return null;
      throw e;
    }
  }

  findActiveByDedupe(dedupeKey: string): Promise<DownloadRow | null> {
    return this.db.first<DownloadRow>(
      `SELECT * FROM downloads WHERE dedupe_key = ? AND status IN (${inList(ACTIVE_STATUSES)}) ORDER BY id DESC LIMIT 1`,
      dedupeKey,
      ...ACTIVE_STATUSES,
    );
  }

  async countRunningForUser(userId: number): Promise<number> {
    const r = await this.db.first<{ c: number }>(
      `SELECT COUNT(*) AS c FROM downloads WHERE user_id = ? AND status IN (${inList(RUNNING_STATUSES)})`,
      userId,
      ...RUNNING_STATUSES,
    );
    return r?.c ?? 0;
  }

  /**
   * Atomically moves a job from one of `from` to `to`. Returns false when the job was not in an
   * allowed state (e.g. already claimed by another invocation).
   */
  async transition(
    id: number,
    from: readonly JobStatus[],
    to: JobStatus,
    now: number,
    extra: Partial<Record<UpdatableField, string | number | null>> = {},
    incrementAttempts = false,
  ): Promise<boolean> {
    const sets = ['status = ?', 'updated_at = ?'];
    const values: (string | number | null)[] = [to, now];
    for (const [k, v] of Object.entries(extra)) {
      if (!UPDATABLE.has(k)) throw new Error(`field not updatable: ${k}`);
      sets.push(`${k} = ?`);
      values.push(v ?? null);
    }
    if (incrementAttempts) sets.push('attempts = attempts + 1');
    const r = await this.db.run(
      `UPDATE downloads SET ${sets.join(', ')} WHERE id = ? AND status IN (${inList(from)})`,
      ...values,
      id,
      ...from,
    );
    return r.changes === 1;
  }

  /** Updates plain fields without changing the status. */
  async patch(id: number, now: number, fields: Partial<Record<UpdatableField, string | number | null>>): Promise<void> {
    const sets = ['updated_at = ?'];
    const values: (string | number | null)[] = [now];
    for (const [k, v] of Object.entries(fields)) {
      if (!UPDATABLE.has(k)) throw new Error(`field not updatable: ${k}`);
      sets.push(`${k} = ?`);
      values.push(v ?? null);
    }
    await this.db.run(`UPDATE downloads SET ${sets.join(', ')} WHERE id = ?`, ...values, id);
  }

  /** Jobs that are "running" but have not progressed for a while (crash / timeout recovery). */
  stuck(olderThan: number, limit = 20): Promise<DownloadRow[]> {
    return this.db.all<DownloadRow>(
      `SELECT * FROM downloads WHERE (status IN ('VALIDATING','PROCESSING') OR (status = 'RECEIVED' AND attempts = 0)) AND updated_at < ? ORDER BY id LIMIT ?`,
      olderThan,
      limit,
    );
  }

  /** Jobs parked after a temporary resolver failure; retry after a short cooldown. */
  dueRetries(olderThan: number, limit = 20): Promise<DownloadRow[]> {
    return this.db.all<DownloadRow>(
      `SELECT * FROM downloads WHERE status = 'RECEIVED' AND attempts > 0 AND updated_at < ? ORDER BY id LIMIT ?`,
      olderThan,
      limit,
    );
  }

  stuckSending(olderThan: number, limit = 20, platform?: string): Promise<DownloadRow[]> {
    return platform
      ? this.db.all<DownloadRow>(
          `SELECT * FROM downloads WHERE status = 'SENDING' AND updated_at < ? AND platform = ? ORDER BY id LIMIT ?`,
          olderThan,
          platform,
          limit,
        )
      : this.db.all<DownloadRow>(
          `SELECT * FROM downloads WHERE status = 'SENDING' AND updated_at < ? ORDER BY id LIMIT ?`,
          olderThan,
          limit,
        );
  }

  /** X uploads use an external transcode + Telegram upload; recover only X sooner than other platforms. */
  stuckSendingForPlatform(platform: string, olderThan: number, limit = 20): Promise<DownloadRow[]> {
    return this.db.all<DownloadRow>(
      `SELECT * FROM downloads WHERE status = 'SENDING' AND platform = ? AND updated_at < ? ORDER BY id LIMIT ?`,
      platform,
      olderThan,
      limit,
    );
  }

  /** Marks READY jobs as EXPIRED once their TTL has passed (their card buttons stop working). */
  async expireOld(now: number): Promise<number> {
    const r = await this.db.run(
      `UPDATE downloads SET status = 'EXPIRED', updated_at = ? WHERE expires_at < ? AND status = 'READY'`,
      now,
      now,
    );
    return r.changes;
  }

  private buildWhere(f: LogFilter): { where: string; params: (string | number)[] } {
    const conds: string[] = [];
    const params: (string | number)[] = [];
    if (f.userId !== undefined) {
      conds.push('d.user_id = ?');
      params.push(f.userId);
    }
    if (f.status === 'ok') conds.push("d.status = 'COMPLETED'");
    if (f.status === 'fail') conds.push("d.status = 'FAILED'");
    if (f.platform) {
      conds.push('d.platform = ?');
      params.push(f.platform);
    }
    if (f.sinceSec !== undefined) {
      conds.push('d.created_at >= ?');
      params.push(f.sinceSec);
    }
    return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
  }

  logs(f: LogFilter, limit: number, offset: number): Promise<DownloadLogRow[]> {
    const { where, params } = this.buildWhere(f);
    return this.db.all<DownloadLogRow>(
      `SELECT d.*, u.telegram_id AS telegram_id, u.username AS username
       FROM downloads d JOIN users u ON u.id = d.user_id ${where}
       ORDER BY d.id DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
  }

  async countLogs(f: LogFilter): Promise<number> {
    const { where, params } = this.buildWhere(f);
    const r = await this.db.first<{ c: number }>(`SELECT COUNT(*) AS c FROM downloads d ${where}`, ...params);
    return r?.c ?? 0;
  }
}
