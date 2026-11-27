import type { Db } from '../client.ts';

export interface UserRow {
  id: number;
  telegram_id: number;
  username: string | null;
  first_name: string | null;
  language: string;
  is_banned: number;
  ban_reason: string | null;
  bot_blocked: number;
  created_at: number;
  last_active_at: number;
}

export interface UserNoteRow {
  id: number;
  user_id: number;
  admin_id: number;
  note: string;
  created_at: number;
}

export class UsersRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  getById(id: number): Promise<UserRow | null> {
    return this.db.first<UserRow>('SELECT * FROM users WHERE id = ?', id);
  }

  getByTelegramId(telegramId: number): Promise<UserRow | null> {
    return this.db.first<UserRow>('SELECT * FROM users WHERE telegram_id = ?', telegramId);
  }

  async upsert(
    t: { telegramId: number; username?: string | null; firstName?: string | null },
    now: number,
  ): Promise<{ user: UserRow; isNew: boolean }> {
    const inserted = await this.db.run(
      `INSERT INTO users (telegram_id, username, first_name, language, created_at, last_active_at)
       VALUES (?, ?, ?, 'ar', ?, ?)
       ON CONFLICT(telegram_id) DO NOTHING`,
      t.telegramId,
      t.username ?? null,
      t.firstName ?? null,
      now,
      now,
    );
    const isNew = inserted.changes === 1;
    if (!isNew) {
      await this.db.run(
        'UPDATE users SET username = ?, first_name = ?, last_active_at = ?, bot_blocked = 0 WHERE telegram_id = ?',
        t.username ?? null,
        t.firstName ?? null,
        now,
        t.telegramId,
      );
    }
    const user = await this.getByTelegramId(t.telegramId);
    if (!user) throw new Error('user upsert failed');
    return { user, isNew };
  }

  async setBanned(id: number, banned: boolean, reason: string | null = null): Promise<boolean> {
    const r = await this.db.run('UPDATE users SET is_banned = ?, ban_reason = ? WHERE id = ?', banned, banned ? reason : null, id);
    return r.changes === 1;
  }

  async setBotBlocked(id: number, blocked: boolean): Promise<void> {
    await this.db.run('UPDATE users SET bot_blocked = ? WHERE id = ?', blocked, id);
  }

  async list(limit: number, offset: number): Promise<UserRow[]> {
    return this.db.all<UserRow>('SELECT * FROM users ORDER BY id DESC LIMIT ? OFFSET ?', limit, offset);
  }

  async count(): Promise<number> {
    const r = await this.db.first<{ c: number }>('SELECT COUNT(*) AS c FROM users');
    return r?.c ?? 0;
  }

  /** Finds a user by numeric Telegram id or by @username (case-insensitive). */
  async search(query: string): Promise<UserRow | null> {
    const q = query.trim().replace(/^@/, '');
    if (/^\d{1,15}$/.test(q)) {
      const byId = await this.getByTelegramId(Number(q));
      if (byId) return byId;
    }
    if (/^[A-Za-z0-9_]{3,32}$/.test(q)) {
      return this.db.first<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1', q);
    }
    return null;
  }

  async addNote(userId: number, adminId: number, note: string, now: number): Promise<void> {
    await this.db.run('INSERT INTO user_notes (user_id, admin_id, note, created_at) VALUES (?, ?, ?, ?)', userId, adminId, note, now);
  }

  notes(userId: number, limit = 5): Promise<UserNoteRow[]> {
    return this.db.all<UserNoteRow>('SELECT * FROM user_notes WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit);
  }
}
