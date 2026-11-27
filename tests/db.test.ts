import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Db } from '../src/database/client.ts';
import { BroadcastsRepo } from '../src/database/repositories/broadcasts.repo.ts';
import { ChannelsRepo } from '../src/database/repositories/channels.repo.ts';
import { DownloadsRepo } from '../src/database/repositories/downloads.repo.ts';
import { PendingRepo } from '../src/database/repositories/pending.repo.ts';
import { RateLimitRepo } from '../src/database/repositories/rate-limit.repo.ts';
import { UpdatesRepo } from '../src/database/repositories/updates.repo.ts';
import { UsersRepo } from '../src/database/repositories/users.repo.ts';
import { applyMigrations, createTestDb, migrationFiles } from './helpers/d1-mock.ts';

async function setup() {
  const d1 = createTestDb();
  const db = new Db(d1);
  return { d1, db, users: new UsersRepo(db), downloads: new DownloadsRepo(db) };
}

describe('D1 schema and migrations', () => {
  it('migrations are idempotent (safe to run repeatedly)', () => {
    const raw = new DatabaseSync(':memory:');
    applyMigrations(raw);
    applyMigrations(raw);
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name);
    for (const t of ['users', 'admins', 'channels', 'downloads', 'broadcasts', 'broadcast_recipients', 'settings', 'system_logs', 'download_cache', 'pending_requests', 'admin_state', 'processed_updates', 'rate_limits', 'user_notes']) {
      assert.ok(tables.includes(t), `missing table ${t}`);
    }
    assert.ok(migrationFiles().length >= 1);
  });

  it('upserts users and reports whether they are new', async () => {
    const { users } = await setup();
    const a = await users.upsert({ telegramId: 1, username: 'a', firstName: 'A' }, 100);
    assert.equal(a.isNew, true);
    const b = await users.upsert({ telegramId: 1, username: 'a2', firstName: 'A' }, 200);
    assert.equal(b.isNew, false);
    assert.equal(b.user.username, 'a2');
    assert.equal(b.user.created_at, 100);
    assert.equal(b.user.last_active_at, 200);
    assert.equal(await users.count(), 1);
  });

  it('enforces foreign keys and cascades deletes', async () => {
    const { db, users, downloads } = await setup();
    await assert.rejects(downloads.create({ userId: 999, chatId: 1, sourceUrl: 'https://x.example.com', dedupeKey: 'k' }, 1, 2), /FOREIGN KEY/);
    const { user } = await users.upsert({ telegramId: 5 }, 1);
    const id = await downloads.create({ userId: user.id, chatId: 5, sourceUrl: 'https://x.example.com', dedupeKey: 'k1' }, 1, 2);
    assert.ok(id);
    await db.run('DELETE FROM users WHERE id = ?', user.id);
    assert.equal((await db.first<{ c: number }>('SELECT COUNT(*) AS c FROM downloads'))?.c, 0);
  });

  it('enforces CHECK constraints', async () => {
    const { db } = await setup();
    await assert.rejects(db.run("INSERT INTO admins (telegram_id, role, created_at) VALUES (1, 'god', 1)"), /CHECK/);
    await assert.rejects(db.run("INSERT INTO users (telegram_id, is_banned, created_at, last_active_at) VALUES (1, 5, 1, 1)"), /CHECK/);
    await assert.rejects(db.run("INSERT INTO system_logs (level, event, created_at) VALUES ('fatal', 'x', 1)"), /CHECK/);
  });

  it('rejects an invalid download status', async () => {
    const { db, users } = await setup();
    const { user } = await users.upsert({ telegramId: 5 }, 1);
    await assert.rejects(
      db.run("INSERT INTO downloads (user_id, chat_id, source_url, status, dedupe_key, created_at, updated_at, expires_at) VALUES (?, 1, 'u', 'DONE', 'k', 1, 1, 2)", user.id),
      /CHECK/,
    );
  });

  it('prevents duplicate in-flight jobs (partial unique index) but allows re-requests after completion', async () => {
    const { users, downloads } = await setup();
    const { user } = await users.upsert({ telegramId: 5 }, 1);
    const first = await downloads.create({ userId: user.id, chatId: 5, sourceUrl: 'https://x.example.com/a', dedupeKey: 'same' }, 1, 100);
    assert.ok(first);
    assert.equal(await downloads.create({ userId: user.id, chatId: 5, sourceUrl: 'https://x.example.com/a', dedupeKey: 'same' }, 2, 100), null);
    assert.equal(await downloads.transition(first, ['RECEIVED'], 'COMPLETED', 3), true);
    assert.ok(await downloads.create({ userId: user.id, chatId: 5, sourceUrl: 'https://x.example.com/a', dedupeKey: 'same' }, 4, 100));
  });

  it('job transitions are atomic compare-and-set operations', async () => {
    const { users, downloads } = await setup();
    const { user } = await users.upsert({ telegramId: 5 }, 1);
    const id = (await downloads.create({ userId: user.id, chatId: 5, sourceUrl: 'https://x.example.com/a', dedupeKey: 'k' }, 1, 100)) as number;
    assert.equal(await downloads.transition(id, ['RECEIVED'], 'VALIDATING', 2, {}, true), true);
    assert.equal(await downloads.transition(id, ['RECEIVED'], 'VALIDATING', 3), false, 'a second claimer must lose');
    assert.equal((await downloads.get(id))?.attempts, 1);
    await assert.rejects(downloads.transition(id, ['VALIDATING'], 'PROCESSING', 4, { status: 'x' } as never), /not updatable/);
  });

  it('D1 batch is atomic: a failing statement rolls the whole batch back', async () => {
    const { db } = await setup();
    await assert.rejects(
      db.batch([db.stmt("INSERT INTO settings (key, value, updated_at) VALUES ('a', '1', 1)"), db.stmt("INSERT INTO admins (telegram_id, role, created_at) VALUES (1, 'bad', 1)")]),
    );
    assert.equal((await db.first<{ c: number }>('SELECT COUNT(*) AS c FROM settings'))?.c, 0);
  });

  it('rate limit windows count, then reset', async () => {
    const { db } = await setup();
    const r = new RateLimitRepo(db);
    assert.equal((await r.hit('k', 60, 1000)).count, 1);
    assert.equal((await r.hit('k', 60, 1010)).count, 2);
    assert.equal((await r.hit('k', 60, 1059)).count, 3);
    assert.equal((await r.hit('k', 60, 1060)).count, 1);
    assert.equal((await r.hit('other', 60, 1060)).count, 1);
  });

  it('processed updates are recorded once', async () => {
    const { db } = await setup();
    const u = new UpdatesRepo(db);
    assert.equal(await u.markProcessed(42, 1), true);
    assert.equal(await u.markProcessed(42, 2), false);
    assert.equal(await u.lastReceivedAt(), 1);
  });

  it('pending requests can be taken only once and expire', async () => {
    const { db, users } = await setup();
    const { user } = await users.upsert({ telegramId: 5 }, 1);
    const p = new PendingRepo(db);
    await p.save(user.id, 5, 'https://x.example.com/a', 100, 200);
    assert.equal((await p.take(user.id, 150))?.url, 'https://x.example.com/a');
    assert.equal(await p.take(user.id, 150), null);
    await p.save(user.id, 5, 'https://x.example.com/b', 100, 200);
    assert.equal(await p.take(user.id, 250), null, 'expired');
  });

  it('channels keep a stable order and can be moved', async () => {
    const { db } = await setup();
    const c = new ChannelsRepo(db);
    const a = await c.create({ chatId: -1001, title: 'A', inviteUrl: 'https://t.me/a' }, 1);
    const b = await c.create({ chatId: -1002, title: 'B', inviteUrl: 'https://t.me/b' }, 1);
    const d = await c.create({ chatId: -1003, title: 'C', inviteUrl: 'https://t.me/c' }, 1);
    assert.deepEqual((await c.list()).map((x) => x.id), [a, b, d]);
    assert.equal(await c.move(d, 'up'), true);
    assert.deepEqual((await c.list()).map((x) => x.id), [a, d, b]);
    assert.equal(await c.move(a, 'up'), false, 'first cannot move up');
    assert.equal(await c.move(b, 'down'), false, 'last cannot move down');
    await assert.rejects(c.create({ chatId: -1001, title: 'dup', inviteUrl: 'https://t.me/x' }, 1), /UNIQUE/);
  });

  it('broadcast recipients are claimed at most once', async () => {
    const { db, users } = await setup();
    for (let i = 1; i <= 5; i++) await users.upsert({ telegramId: i }, 1);
    await users.setBanned((await users.getByTelegramId(2))!.id, true);
    await users.setBotBlocked((await users.getByTelegramId(3))!.id, true);
    const b = new BroadcastsRepo(db);
    const { id, total } = await b.create(1, 'text', '{}', 10);
    assert.equal(total, 3, 'banned and bot-blocked users are excluded');
    const first = await b.claimChunk(id, 2);
    const second = await b.claimChunk(id, 2);
    const third = await b.claimChunk(id, 2);
    assert.equal(first.length, 2);
    assert.equal(second.length, 1);
    assert.equal(third.length, 0);
    const ids = new Set([...first, ...second].map((r) => r.id));
    assert.equal(ids.size, 3, 'no recipient claimed twice');
    assert.ok([...first, ...second].every((r) => r.telegram_id > 0));
  });
});
