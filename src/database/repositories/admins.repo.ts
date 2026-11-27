import type { Db } from '../client.ts';
import type { Role } from '../../types/index.ts';

export interface AdminRow {
  id: number;
  telegram_id: number;
  role: Role;
  permissions: string | null;
  added_by: number | null;
  created_at: number;
}

export class AdminsRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  get(telegramId: number): Promise<AdminRow | null> {
    return this.db.first<AdminRow>('SELECT * FROM admins WHERE telegram_id = ?', telegramId);
  }

  list(): Promise<AdminRow[]> {
    return this.db.all<AdminRow>('SELECT * FROM admins ORDER BY id');
  }

  async upsert(telegramId: number, role: Role, addedBy: number | null, now: number, permissions: string | null = null): Promise<void> {
    await this.db.run(
      `INSERT INTO admins (telegram_id, role, permissions, added_by, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(telegram_id) DO UPDATE SET role = excluded.role, permissions = excluded.permissions`,
      telegramId,
      role,
      permissions,
      addedBy,
      now,
    );
  }

  async remove(telegramId: number): Promise<boolean> {
    const r = await this.db.run('DELETE FROM admins WHERE telegram_id = ?', telegramId);
    return r.changes === 1;
  }
}
