import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_CALLBACK_BYTES } from '../src/constants.ts';
import { cb } from '../src/keyboards/common.ts';
import { ALICE, BOB, CHANNEL_A, OWNER, callbacksOf, createHarness } from './helpers/harness.ts';

const LINK = 'https://www.tiktok.com/@u/video/7234567890123456789';
/** Destructive actions are exercised by dedicated tests; the crawler skips them to keep its fixture intact. */
const SKIP = [/^a:chy:/, /^a:adx:/, /^a:bck:/];

describe('button crawler: no decorative or broken buttons in the admin panel', () => {
  it('presses every reachable admin button as the owner; each one is handled and renders something', async () => {
    const h = await createHarness();
    // fixture with data on every screen
    await h.say(ALICE, LINK);
    await h.say(BOB, '/start');
    await h.app().channels.create({ chatId: CHANNEL_A, title: 'Chan', inviteUrl: 'https://t.me/chan' }, h.clock.now);
    h.tg.botAdminChats.add(CHANNEL_A);
    await h.app().admins.upsert(3001, 'moderator', OWNER, h.clock.now);
    await h.app().broadcast.start(OWNER, 'text', { kind: 'copy', fromChatId: OWNER, messageId: 1 });
    await h.app().db.run("UPDATE downloads SET status = 'FAILED', error_code = 'RESOLVER_FAILED'");

    const visited = new Set<string>();
    const queue: string[] = ['a:home'];
    const problems: string[] = [];
    while (queue.length > 0 && visited.size < 400) {
      const data = queue.shift() as string;
      if (visited.has(data) || SKIP.some((re) => re.test(data))) continue;
      visited.add(data);
      h.tg.clear();
      await h.press(OWNER, data);
      const rendered = h.tg.of('edit', OWNER).length + h.tg.of('message', OWNER).length + h.tg.of('document', OWNER).length;
      const answer = h.lastAnswer();
      // Intended alerts: the channel test reports its result as an alert, and the owner cannot be banned.
      const intendedAlert = answer?.alert === true && (answer.text?.startsWith('🟢') || answer.text?.startsWith('🔴') || answer.text === 'لا يمكن حظر مالك أو مسؤول.');
      if (rendered === 0 && !intendedAlert) problems.push(`${data}: rendered nothing`);
      if (answer?.alert && !intendedAlert) problems.push(`${data}: alert "${answer.text}"`);
      for (const next of h.tg.log.flatMap((e) => callbacksOf(e.keyboard))) {
        if (!next.startsWith('u:') && !visited.has(next)) queue.push(next);
      }
    }
    assert.deepEqual(problems, []);
    const unknown = await h.app().db.first<{ c: number }>("SELECT COUNT(*) AS c FROM system_logs WHERE event = 'callback.unknown'");
    assert.equal(unknown?.c, 0, 'no callback fell through to the "unknown" branch');
    assert.ok(visited.size >= 50, `the crawl only reached ${visited.size} buttons`);
    for (const expected of ['a:us:0', 'a:ch', 'a:lg:a:-:7:0', 'a:st:t', 'a:bc', 'a:se', 'a:sy', 'a:ad', 'a:pl', 'a:er:0', 'a:ver', 'a:bcl', 'a:lx:a:-:7']) {
      assert.ok(visited.has(expected), `crawler never reached ${expected}`);
    }
  });

  it('all callback_data produced by the panel fits Telegram\'s 64-byte limit', async () => {
    assert.throws(() => cb('x', 'a'.repeat(MAX_CALLBACK_BYTES + 1)));
    assert.doesNotThrow(() => cb('x', 'a'.repeat(MAX_CALLBACK_BYTES)));
    // the longest dynamic callbacks the panel can generate
    for (const data of ['a:ere:RESOLVER_NOT_CONFIGURED', 'a:setb:force_sub_enabled', 'a:set:max_concurrent_jobs', 'a:lg:a:dailymotion:30:123456', 'a:adr:9999999999999:moderator', 'a:lgp:a:dailymotion:30', 'a:che:1234567890:l']) {
      assert.doesNotThrow(() => cb('x', data), data);
    }
  });

  it('every button in the user-facing flows works (menu, subscription, download card)', async () => {
    const h = await createHarness();
    await h.app().channels.create({ chatId: CHANNEL_A, title: 'Chan', inviteUrl: 'https://t.me/chan' }, h.clock.now);
    await h.say(ALICE, LINK);
    assert.ok(callbacksOf(h.tg.lastKeyboard(ALICE)).includes('s:check'));
    h.tg.setMember(CHANNEL_A, ALICE, 'member');
    await h.press(ALICE, 's:check');
    const card = h.tg.log.flatMap((e) => callbacksOf(e.keyboard)).filter((c) => c.startsWith('d:'));
    assert.ok(card.length >= 5, 'video, qualities, audio, info, close');
    for (const data of card.filter((c) => !c.endsWith(':x'))) {
      h.tg.clear();
      await h.press(ALICE, data);
      assert.notEqual(h.lastAnswer()?.alert, true, `${data} must work`);
    }
    const unknown = await h.app().db.first<{ c: number }>("SELECT COUNT(*) AS c FROM system_logs WHERE event = 'callback.unknown'");
    assert.equal(unknown?.c, 0);
  });
});
