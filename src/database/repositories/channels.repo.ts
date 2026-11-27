import type { Db } from '../client.ts';

export interface ChannelRow {
  id: number;
  chat_id: number;
  title: string;
  invite_url: string;
  is_active: number;
  position: number;
  bot_ok: number | null;
  last_error: string | null;
  last_checked_at: number | null;
  created_at: number;
}

export class ChannelsRepo {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  list(activeOnly = false): Promise<ChannelRow[]> {
    return this.db.all<ChannelRow>(
      `SELECT * FROM channels ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY position, id`,
    );
  }

  get(id: number): Promise<ChannelRow | null> {
    return this.db.first<ChannelRow>('SELECT * FROM channels WHERE id = ?', id);
  }

  getByChatId(chatId: number): Promise<ChannelRow | null> {
    return this.db.first<ChannelRow>('SELECT * FROM channels WHERE chat_id = ?', chatId);
  }

  async create(c: { chatId: number; title: string; inviteUrl: string }, now: number): Promise<number> {
    const max = await this.db.first<{ m: number | null }>('SELECT MAX(position) AS m FROM channels');
    const r = await this.db.run(
      'INSERT INTO channels (chat_id, title, invite_url, position, created_at) VALUES (?, ?, ?, ?, ?)',
      c.chatId,
      c.title,
      c.inviteUrl,
      (max?.m ?? 0) + 1,
      now,
    );
    return r.lastId;
  }

  async update(id: number, fields: { title?: string; inviteUrl?: string; isActive?: boolean }): Promise<boolean> {
    const sets: string[] = [];
    const values: (string | number | boolean)[] = [];
    if (fields.title !== undefined) {
      sets.push('title = ?');
      values.push(fields.title);
    }
    if (fields.inviteUrl !== undefined) {
      sets.push('invite_url = ?');
      values.push(fields.inviteUrl);
    }
    if (fields.isActive !== undefined) {
      sets.push('is_active = ?');
      values.push(fields.isActive);
    }
    if (sets.length === 0) return false;
    const r = await this.db.run(`UPDATE channels SET ${sets.join(', ')} WHERE id = ?`, ...values, id);
    return r.changes === 1;
  }

  async remove(id: number): Promise<boolean> {
    const r = await this.db.run('DELETE FROM channels WHERE id = ?', id);
    return r.changes === 1;
  }

  /** Moves a channel one step up or down in the display order by swapping positions. */
  async move(id: number, direction: 'up' | 'down'): Promise<boolean> {
    const all = await this.list(false);
    const idx = all.findIndex((c) => c.id === id);
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    const a = all[idx];
    const b = all[swapIdx];
    if (idx < 0 || !a || !b) return false;
    // Re-number sequentially first so equal positions can never block a swap.
    const ordered = [...all];
    ordered[idx] = b;
    ordered[swapIdx] = a;
    await this.db.batch(ordered.map((c, i) => this.db.stmt('UPDATE channels SET position = ? WHERE id = ?', i + 1, c.id)));
    return true;
  }

  async setHealth(id: number, ok: boolean, error: string | null, now: number): Promise<void> {
    await this.db.run('UPDATE channels SET bot_ok = ?, last_error = ?, last_checked_at = ? WHERE id = ?', ok, error, now, id);
  }
}
