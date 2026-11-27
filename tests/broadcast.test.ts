import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseButtons } from '../src/services/broadcast.service.ts';
import { TelegramApiError } from '../src/telegram/api.ts';
import { broadcastQueueHandler } from '../src/queues/consumers.ts';
import type { BroadcastQueueMessage } from '../src/types/index.ts';
import { ALICE, BOB, MOD, OWNER, SUPPORT, callbacksOf, createHarness } from './helpers/harness.ts';
import type { Harness } from './helpers/harness.ts';

const LINK = 'https://www.tiktok.com/@u/video/7234567890123456789';
const USERS = [ALICE, BOB, 2003, 2004];

async function registerAll(h: Harness, ids = USERS): Promise<void> {
  for (const id of ids) await h.say(id, '/start');
  h.tg.clear();
}
function copiesTo(h: Harness, chatId: number): number {
  return h.tg.of('copy', chatId).length;
}
async function row(h: Harness, id = 1) {
  return h.app().broadcasts.get(id);
}
async function compose(h: Harness, type: string, content: string | Record<string, unknown>): Promise<void> {
  await h.press(OWNER, `a:bcn:${type}`);
  if (typeof content === 'string') await h.say(OWNER, content);
  else await h.sendRaw(OWNER, content);
}

describe('broadcast: compose, preview, confirm', () => {
  it('requires a preview and an explicit confirmation before anything is sent', async () => {
    const h = await createHarness();
    await registerAll(h);
    await compose(h, 'text', 'إعلان مهم للجميع');
    assert.equal(copiesTo(h, OWNER), 1, 'the admin sees a preview');
    assert.ok(h.tg.lastText(OWNER).includes('سيتم الإرسال إلى'));
    assert.deepEqual(callbacksOf(h.tg.lastKeyboard(OWNER)).sort(), ['a:bcc', 'a:bcx']);
    for (const u of USERS) assert.equal(copiesTo(h, u), 0);
    await h.press(OWNER, 'a:bcx');
    await h.press(OWNER, 'a:bcc');
    assert.equal(h.lastAnswer()?.alert, true, 'nothing left to confirm after cancel');
    for (const u of USERS) assert.equal(copiesTo(h, u), 0);
    assert.equal(await row(h), null);
  });

  it('sends to every active user exactly once and reports the final results to the admin', async () => {
    const h = await createHarness();
    await registerAll(h);
    await compose(h, 'text', 'مرحبًا بكم');
    h.tg.clear();
    await h.press(OWNER, 'a:bcc');
    for (const u of USERS) {
      const copies = h.tg.of('copy', u);
      assert.equal(copies.length, 1, `user ${u}`);
      assert.equal(copies[0]?.fromChatId, OWNER);
    }
    const b = await row(h);
    assert.equal(b?.status, 'COMPLETED');
    assert.equal(b?.total_targets, USERS.length + 1, 'users + the owner');
    assert.equal(b?.success_count, USERS.length + 1);
    const report = h.tg.texts(OWNER).find((t) => t.includes('اكتمل البث الجماعي'));
    assert.ok(report);
    for (const part of ['إجمالي المستهدفين', 'تم الإرسال', 'فشل الإرسال', 'مستخدمون غير متاحون', 'نسبة النجاح: 100%']) assert.ok(report.includes(part), part);
  });

  it('a second confirm press cannot start a second broadcast', async () => {
    const h = await createHarness();
    await registerAll(h);
    await compose(h, 'text', 'x');
    await h.press(OWNER, 'a:bcc');
    await h.press(OWNER, 'a:bcc');
    assert.equal(h.lastAnswer()?.alert, true);
    assert.equal((await h.app().broadcasts.list(10)).length, 1);
    for (const u of USERS) assert.equal(copiesTo(h, u), 1);
  });

  it('excludes banned users and users who blocked the bot', async () => {
    const h = await createHarness();
    await registerAll(h);
    await h.app().users.setBanned((await h.user(BOB))!.id, true);
    await h.app().users.setBotBlocked((await h.user(2003))!.id, true);
    await compose(h, 'text', 'x');
    await h.press(OWNER, 'a:bcc');
    assert.equal(copiesTo(h, BOB), 0);
    assert.equal(copiesTo(h, 2003), 0);
    assert.equal(copiesTo(h, ALICE), 1);
    assert.equal((await row(h))?.total_targets, 3);
  });

  it('supports photo and video with captions (validated by type)', async () => {
    const h = await createHarness();
    await registerAll(h, [ALICE]);
    await h.press(OWNER, 'a:bcn:photo');
    await h.say(OWNER, 'just text');
    assert.ok(h.tg.lastText(OWNER).includes('أرسل صورة'));
    await h.sendRaw(OWNER, { photo: [{ file_id: 'p1' }], caption: 'وصف الصورة' });
    assert.ok(h.tg.lastText(OWNER).includes('سيتم الإرسال'));
    await h.press(OWNER, 'a:bcc');
    assert.equal(copiesTo(h, ALICE), 1);

    await h.press(OWNER, 'a:bcn:video');
    await h.sendRaw(OWNER, { photo: [{ file_id: 'p1' }] });
    assert.ok(h.tg.lastText(OWNER).includes('أرسل فيديو'));
    await h.sendRaw(OWNER, { video: { file_id: 'v1' }, caption: 'cap' });
    await h.press(OWNER, 'a:bcc');
    assert.equal(copiesTo(h, ALICE), 2);
  });

  it('supports messages with URL buttons (validated)', async () => {
    const h = await createHarness();
    await registerAll(h, [ALICE]);
    await compose(h, 'buttons', 'اشترك الآن');
    assert.ok(h.tg.lastText(OWNER).includes('نص الزر | https://'));
    await h.say(OWNER, 'بدون فاصل');
    assert.ok(h.tg.lastText(OWNER).includes('السطر غير صالح'));
    await h.say(OWNER, 'قناتنا | http://insecure.example.com');
    assert.ok(h.tg.lastText(OWNER).includes('https://'));
    await h.say(OWNER, 'قناتنا | https://t.me/channel\nموقعنا | https://example.com');
    await h.press(OWNER, 'a:bcc');
    const copy = h.tg.of('copy', ALICE)[0];
    assert.deepEqual(copy?.keyboard?.inline_keyboard.flat().map((b) => [b.text, b.url]), [['قناتنا', 'https://t.me/channel'], ['موقعنا', 'https://example.com']]);
  });

  it('parseButtons limits and validation', () => {
    assert.equal(parseButtons('a | https://x.example.com').buttons.length, 1);
    assert.ok(parseButtons('').error);
    assert.ok(parseButtons(Array.from({ length: 7 }, (_, i) => `b${i} | https://x.example.com`).join('\n')).error);
    assert.ok(parseButtons(`${'x'.repeat(41)} | https://x.example.com`).error);
    assert.ok(parseButtons('a | javascript:alert(1)').error);
  });

  it('update / maintenance / important notices have their own headers and escape HTML', async () => {
    const h = await createHarness();
    await registerAll(h, [ALICE]);
    const cases: [string, string][] = [['update', 'إعلان تحديث جديد'], ['maintenance', 'إشعار صيانة'], ['important', 'إشعار مهم']];
    for (const [type, header] of cases) {
      h.tg.clear();
      await compose(h, type, 'نص <b>x</b> & y');
      await h.press(OWNER, 'a:bcc');
      const msg = h.tg.of('message', ALICE)[0];
      assert.ok(msg?.text?.includes(header), type);
      assert.ok(msg?.text?.includes('نص &lt;b&gt;x&lt;/b&gt; &amp; y'));
    }
  });

  it('only users with the broadcast permission can use it (moderator, support denied; admin allowed)', async () => {
    const h = await createHarness();
    await h.app().admins.upsert(MOD, 'moderator', OWNER, h.clock.now);
    await h.app().admins.upsert(SUPPORT, 'support', OWNER, h.clock.now);
    await h.app().admins.upsert(10, 'admin', OWNER, h.clock.now);
    for (const id of [MOD, SUPPORT]) {
      await h.press(id, 'a:bcn:text');
      assert.equal(h.lastAnswer()?.alert, true);
      await h.press(id, 'a:bcc');
      assert.equal(h.lastAnswer()?.alert, true);
    }
    await h.press(10, 'a:bcn:text');
    assert.equal(h.lastAnswer()?.alert, false);
    assert.ok((await h.app().adminState.get(10)) !== null);
  });
});

describe('broadcast: delivery engine', () => {
  async function prepared(h: Harness, users = USERS): Promise<number> {
    await registerAll(h, [...users, OWNER]); // the owner is a user too: 5 targets in total
    const { id } = await h.app().broadcasts.create(OWNER, 'text', JSON.stringify({ kind: 'copy', fromChatId: OWNER, messageId: 1 }), h.clock.now);
    return id;
  }

  it('handles users who blocked the bot: marks them unavailable and skips them next time', async () => {
    const h = await createHarness();
    await registerAll(h);
    h.tg.onSend = (chat) => {
      if (chat === BOB) throw new TelegramApiError('copyMessage', 403, 'Forbidden: bot was blocked by the user');
    };
    await compose(h, 'text', 'x');
    h.tg.clear();
    await h.press(OWNER, 'a:bcc');
    const b = await row(h);
    assert.equal(b?.blocked_count, 1);
    assert.equal(b?.success_count, USERS.length);
    assert.equal(b?.status, 'COMPLETED');
    assert.equal((await h.user(BOB)) && (await h.app().users.getByTelegramId(BOB))?.bot_blocked, 1);
    await compose(h, 'text', 'second');
    h.tg.clear();
    await h.press(OWNER, 'a:bcc');
    assert.equal((await row(h, 2))?.total_targets, USERS.length, 'blocked user is no longer targeted');
    assert.equal(copiesTo(h, BOB), 0);
  });

  it('a user who writes to the bot again becomes reachable again', async () => {
    const h = await createHarness();
    await registerAll(h);
    await h.app().users.setBotBlocked((await h.user(BOB))!.id, true);
    await h.say(BOB, '/start');
    assert.equal((await h.app().users.getByTelegramId(BOB))?.bot_blocked, 0);
  });

  it('counts other Telegram failures as failed without affecting the rest', async () => {
    const h = await createHarness();
    await registerAll(h);
    h.tg.onSend = (chat) => {
      if (chat === 2003) throw new TelegramApiError('copyMessage', 400, 'Bad Request: message to copy not found');
    };
    await compose(h, 'text', 'x');
    await h.press(OWNER, 'a:bcc');
    const b = await row(h);
    assert.equal(b?.failure_count, 1);
    assert.equal(b?.blocked_count, 0);
    assert.equal(b?.success_count, USERS.length);
  });

  it('respects Telegram rate limits (429): pauses, never loses or duplicates a recipient', async () => {
    const h = await createHarness();
    const id = await prepared(h);
    let throttled = false;
    h.tg.onSend = (chat) => {
      if (chat === BOB && !throttled) {
        throttled = true;
        throw new TelegramApiError('copyMessage', 429, 'Too Many Requests: retry after 5', 5);
      }
    };
    const app = h.app();
    const first = await app.broadcast.processChunk(id);
    assert.equal(first.done, false);
    assert.equal(first.delaySec, 6, 'retry_after + 1');
    assert.equal((await row(h, id))?.status, 'RUNNING');
    const sentAfterFirst = h.tg.of('copy').length;
    assert.equal(sentAfterFirst, 1, 'only the recipient before the throttled one was sent');
    // still paused: nothing happens until the delay passed
    const early = await h.app().broadcast.processChunk(id);
    assert.equal(early.done, false);
    assert.equal(h.tg.of('copy').length, sentAfterFirst);
    h.advance(6);
    for (let i = 0; i < 5; i++) if ((await h.app().broadcast.processChunk(id)).done) break;
    const perUser = new Map<number, number>();
    for (const c of h.tg.of('copy')) perUser.set(c.chatId, (perUser.get(c.chatId) ?? 0) + 1);
    assert.equal(perUser.size, USERS.length + 1);
    assert.ok([...perUser.values()].every((n) => n === 1), 'every user exactly once');
    assert.equal((await row(h, id))?.status, 'COMPLETED');
  });

  it('works in chunks (batch size setting) and exposes progress', async () => {
    const h = await createHarness();
    const id = await prepared(h);
    await h.app().settings.set('broadcast_batch_size', '2');
    const r1 = await h.app().broadcast.processChunk(id);
    assert.equal(r1.done, false);
    assert.equal(h.tg.of('copy').length, 2);
    await h.press(OWNER, `a:bcv:${id}`);
    assert.ok(h.tg.lastText(OWNER).includes('✅ تم الإرسال: 2'));
    assert.ok(h.tg.lastText(OWNER).includes('⏳ بالانتظار: 3'));
    await h.app().broadcast.processChunk(id);
    const r3 = await h.app().broadcast.processChunk(id);
    assert.equal(r3.done, true);
    assert.equal(h.tg.of('copy').length, 5);
  });

  it('parallel invocations never send the same message twice (atomic claim)', async () => {
    const h = await createHarness();
    const id = await prepared(h);
    await Promise.all([h.app().broadcast.processChunk(id), h.app().broadcast.processChunk(id), h.app().broadcast.processChunk(id)]);
    const perUser = new Map<number, number>();
    for (const c of h.tg.of('copy')) perUser.set(c.chatId, (perUser.get(c.chatId) ?? 0) + 1);
    assert.ok([...perUser.values()].every((n) => n === 1));
    assert.equal(perUser.size, USERS.length + 1);
  });

  it('recipients left in SENDING by a crashed worker are failed, never re-sent', async () => {
    const h = await createHarness();
    const id = await prepared(h);
    await h.app().db.run("UPDATE broadcast_recipients SET status = 'SENDING' WHERE broadcast_id = ?", id);
    const r = await h.app().broadcast.processChunk(id);
    assert.equal(r.done, true);
    assert.equal(h.tg.of('copy').length, 0);
    const b = await row(h, id);
    assert.equal(b?.status, 'COMPLETED');
    assert.equal(b?.failure_count, USERS.length + 1);
  });

  it('can be cancelled while running; the admin gets a partial report', async () => {
    const h = await createHarness();
    const id = await prepared(h);
    await h.app().settings.set('broadcast_batch_size', '2');
    await h.app().broadcast.processChunk(id);
    h.tg.clear();
    await h.press(OWNER, `a:bck:${id}`);
    assert.equal((await row(h, id))?.status, 'CANCELLED');
    assert.ok(h.tg.texts(OWNER).some((t) => t.includes('تم إلغاء البث')));
    assert.equal((await h.app().broadcast.processChunk(id)).done, true);
    assert.equal(h.tg.of('copy').length, 0, 'nothing sent after cancellation');
    await h.press(OWNER, `a:bck:${id}`);
    assert.equal(h.lastAnswer()?.alert, true, 'cannot cancel twice');
  });

  it('a broadcast to zero users completes immediately', async () => {
    const h = await createHarness();
    const res = await h.app().broadcast.start(OWNER, 'text', { kind: 'copy', fromChatId: OWNER, messageId: 1 });
    assert.equal(res.total, 0);
    assert.equal((await row(h, res.id))?.status, 'COMPLETED');
  });

  it('does not block link processing while a broadcast is running', async () => {
    const h = await createHarness();
    await registerAll(h);
    const app = h.app();
    void app.broadcast.start(OWNER, 'text', { kind: 'copy', fromChatId: OWNER, messageId: 1 });
    await h.say(ALICE, LINK);
    assert.ok(h.tg.log.some((e) => callbacksOf(e.keyboard).some((c) => /^d:\d+:v$/.test(c))), 'download card shown');
    await app.settle();
  });

  it('Cron continues running broadcasts (fallback when Queues are not used)', async () => {
    const h = await createHarness();
    const id = await prepared(h);
    await h.app().settings.set('broadcast_batch_size', '2');
    await h.app().broadcast.processChunk(id);
    const { runScheduled } = await import('../src/scheduled.ts');
    await runScheduled(h.env, undefined, (h.clock.now + 30) * 1000, h.overrides());
    assert.equal((await row(h, id))?.status, 'COMPLETED');
    assert.equal(h.tg.of('copy').length, 5);
  });

  it('Queue mode: enqueues chunks and the consumer re-enqueues with a delay until done', async () => {
    const h = await createHarness();
    const sent: { msg: BroadcastQueueMessage; delay: number | undefined }[] = [];
    const env = { ...h.env, BROADCAST_QUEUE: { send: async (msg: BroadcastQueueMessage, o?: { delaySeconds?: number }) => void sent.push({ msg, delay: o?.delaySeconds }) } };
    const app = h.app();
    void app;
    await registerAll(h);
    await h.app().settings.set('broadcast_batch_size', '2');
    const { App } = await import('../src/app.ts');
    const queueApp = new App(env, undefined, h.overrides());
    const res = await queueApp.broadcast.start(OWNER, 'text', { kind: 'copy', fromChatId: OWNER, messageId: 1 });
    await queueApp.settle();
    assert.deepEqual(sent.map((s) => s.msg), [{ type: 'chunk', broadcastId: res.id }]);
    let acked = 0;
    const delays: (number | undefined)[] = [];
    for (let i = 0; i < 6 && sent.length > 0; i++) {
      const next = sent.shift()!;
      const batch = { queue: 'ultimate-broadcast', messages: [{ id: 'm', body: next.msg, attempts: 1, ack: () => void acked++, retry: () => undefined }], ackAll: () => undefined, retryAll: () => undefined } as unknown as MessageBatch<BroadcastQueueMessage>;
      await broadcastQueueHandler(batch, env, { waitUntil: () => undefined, passThroughOnException: () => undefined }, h.overrides());
      await new Promise((r) => setTimeout(r, 5));
      delays.push(...sent.map((s) => s.delay));
    }
    assert.equal(acked, 2, '4 users with batch size 2 = 2 chunks');
    assert.deepEqual(delays, [1], 'the next chunk is scheduled with a 1 second delay; the last chunk schedules nothing');
    assert.equal((await row(h, res.id))?.status, 'COMPLETED');
    assert.equal(h.tg.of('copy').length, USERS.length);
  });
});
