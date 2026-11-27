import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { App } from '../src/app.ts';
import { downloadQueueHandler } from '../src/queues/consumers.ts';
import { runScheduled } from '../src/scheduled.ts';
import type { DownloadQueueMessage } from '../src/types/index.ts';
import { ALICE, CHANNEL_A, OWNER, callbacksOf, createHarness } from './helpers/harness.ts';

const LINK = 'https://www.tiktok.com/@u/video/7234567890123456789';
const DAY = 86400;
const ctx: ExecutionContext = { waitUntil: () => undefined, passThroughOnException: () => undefined };

/** A scheduledTime (ms) whose UTC minute is `minute`, anchored near the harness clock. */
function atMinute(nowSec: number, minute: number): number {
  const d = new Date(nowSec * 1000);
  d.setUTCMinutes(minute, 0, 0);
  return d.getTime();
}

describe('cron maintenance', () => {
  async function seedOld(h: Awaited<ReturnType<typeof createHarness>>) {
    const app = h.app();
    const now = h.clock.now;
    await app.db.run('INSERT INTO processed_updates (update_id, received_at) VALUES (1, ?), (2, ?)', now - 3 * DAY, now - 10);
    await app.db.run("INSERT INTO rate_limits (key, count, window_start) VALUES ('old', 1, ?), ('new', 1, ?)", now - 2 * DAY, now - 5);
    await app.db.run("INSERT INTO download_cache (cache_key, metadata, expires_at) VALUES ('expired', '{}', ?), ('fresh', '{}', ?)", now - 1, now + 500);
    await app.db.run("INSERT INTO system_logs (level, event, created_at) VALUES ('error', 'ancient', ?), ('error', 'recent', ?)", now - 40 * DAY, now - 10);
    await app.users.upsert({ telegramId: 5 }, now);
    const uid = (await app.users.getByTelegramId(5))!.id;
    await app.db.run("INSERT INTO pending_requests (user_id, chat_id, url, created_at, expires_at) VALUES (?, 5, 'https://x.example.com', ?, ?)", uid, now - 7200, now - 3600);
  }
  const count = async (h: Awaited<ReturnType<typeof createHarness>>, sql: string): Promise<number> => (await h.app().db.first<{ c: number }>(sql))?.c ?? 0;

  it('every 15 minutes it purges stale rows and keeps fresh ones', async () => {
    const h = await createHarness();
    await seedOld(h);
    await runScheduled(h.env, undefined, atMinute(h.clock.now, 15), h.overrides());
    assert.equal(await count(h, 'SELECT COUNT(*) AS c FROM processed_updates'), 1);
    assert.equal(await count(h, "SELECT COUNT(*) AS c FROM rate_limits WHERE key = 'old'"), 0);
    assert.equal(await count(h, "SELECT COUNT(*) AS c FROM rate_limits WHERE key = 'new'"), 1);
    assert.equal(await count(h, "SELECT COUNT(*) AS c FROM download_cache WHERE cache_key = 'expired'"), 0);
    assert.equal(await count(h, "SELECT COUNT(*) AS c FROM download_cache WHERE cache_key = 'fresh'"), 1);
    assert.equal(await count(h, "SELECT COUNT(*) AS c FROM system_logs WHERE event = 'ancient'"), 0);
    assert.equal(await count(h, "SELECT COUNT(*) AS c FROM system_logs WHERE event = 'recent'"), 1);
    assert.equal(await count(h, 'SELECT COUNT(*) AS c FROM pending_requests'), 0);
  });

  it('does not run the cleanup on other minutes', async () => {
    const h = await createHarness();
    await seedOld(h);
    await runScheduled(h.env, undefined, atMinute(h.clock.now, 7), h.overrides());
    assert.equal(await count(h, 'SELECT COUNT(*) AS c FROM processed_updates'), 2);
  });

  it('every run expires old cards and recovers stalled jobs', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    h.advance(31 * 60);
    await runScheduled(h.env, undefined, atMinute(h.clock.now, 3), h.overrides());
    assert.equal((await h.app().db.first<{ status: string }>('SELECT status FROM downloads'))?.status, 'EXPIRED');
  });

  it('hourly: checks the bot\'s permissions in every channel and alerts the owner about problems', async () => {
    const h = await createHarness();
    const good = await h.app().channels.create({ chatId: CHANNEL_A, title: 'Good', inviteUrl: 'https://t.me/good' }, 1);
    const bad = await h.app().channels.create({ chatId: -1001000000009, title: 'Bad<script>', inviteUrl: 'https://t.me/bad' }, 1);
    h.tg.botAdminChats.add(CHANNEL_A);
    await runScheduled(h.env, undefined, atMinute(h.clock.now, 0), h.overrides());
    assert.equal((await h.app().channels.get(good))?.bot_ok, 1);
    assert.equal((await h.app().channels.get(bad))?.bot_ok, 0);
    const alerts = h.tg.texts(OWNER).filter((t) => t.includes('تنبيه'));
    assert.equal(alerts.length, 1);
    assert.ok(alerts[0]?.includes('Badscript'), 'HTML characters are stripped from alerts');
    await runScheduled(h.env, undefined, atMinute(h.clock.now, 0), h.overrides());
    assert.equal(h.tg.texts(OWNER).filter((t) => t.includes('تنبيه')).length, 1, 'throttled');
  });

  it('hourly check is skipped when forced subscription is disabled', async () => {
    const h = await createHarness();
    await h.app().channels.create({ chatId: -1001000000009, title: 'Bad', inviteUrl: 'https://t.me/bad' }, 1);
    await h.app().settings.set('force_sub_enabled', '0');
    await runScheduled(h.env, undefined, atMinute(h.clock.now, 0), h.overrides());
    assert.equal(h.tg.log.length, 0);
  });
});

describe('Queue mode for downloads (DOWNLOAD_QUEUE bound)', () => {
  it('enqueues analysis and delivery; the consumer performs them', async () => {
    const h = await createHarness();
    const queued: DownloadQueueMessage[] = [];
    const env = { ...h.env, DOWNLOAD_QUEUE: { send: async (m: DownloadQueueMessage) => void queued.push(m) } };
    const run = async (): Promise<void> => {
      const batchMessages = queued.splice(0).map((body) => ({ id: 'm', body, attempts: 1, ack: () => undefined, retry: () => undefined }));
      await downloadQueueHandler({ queue: 'ultimate-downloads', messages: batchMessages, ackAll: () => undefined, retryAll: () => undefined } as unknown as MessageBatch<DownloadQueueMessage>, env, ctx, h.overrides());
    };
    const app = new App(env, undefined, h.overrides());
    const user = (await app.accounts.register({ id: ALICE, first_name: 'A' })).user;
    const id = await app.download.submitLink(user, ALICE, LINK);
    await app.settle();
    assert.deepEqual(queued, [{ type: 'analyze', downloadId: id }]);
    assert.equal(h.resolver.calls.length, 0, 'nothing is processed inline in queue mode');
    assert.equal((await app.downloads.get(id))?.status, 'RECEIVED');

    await run();
    assert.equal((await h.app().downloads.get(id))?.status, 'READY');
    const data = h.tg.log.flatMap((e) => callbacksOf(e.keyboard)).find((c) => c === `d:${id}:v`);
    assert.ok(data);

    const app2 = new App(env, undefined, h.overrides());
    await app2.download.select(user, ALICE, id, 'v', undefined);
    await app2.settle();
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.type, 'deliver');
    assert.equal((await h.app().downloads.get(id))?.status, 'SENDING');
    await run();
    assert.equal(h.tg.of('video', ALICE).length, 1);
    assert.equal((await h.app().downloads.get(id))?.status, 'COMPLETED');
  });

  it('a failing job step is retried by the queue (message.retry) instead of being lost', async () => {
    const h = await createHarness();
    let retried = 0;
    let acked = 0;
    const broken = { ...h.env, DB: { prepare: () => { throw new Error('db down'); } } as unknown as D1Database };
    const batch = { queue: 'ultimate-downloads', messages: [{ id: 'm', body: { type: 'analyze', downloadId: 1 }, attempts: 1, ack: () => void acked++, retry: () => void retried++ }], ackAll: () => undefined, retryAll: () => undefined } as unknown as MessageBatch<DownloadQueueMessage>;
    await downloadQueueHandler(batch, broken, ctx, h.overrides());
    assert.equal(retried, 1);
    assert.equal(acked, 0);
  });
});
