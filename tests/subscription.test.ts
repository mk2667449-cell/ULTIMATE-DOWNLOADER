import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TelegramApiError } from '../src/telegram/api.ts';
import { ALICE, BOB, CHANNEL_A, CHANNEL_B, OWNER, buttonTexts, callbacksOf, createHarness } from './helpers/harness.ts';
import type { Harness } from './helpers/harness.ts';

const LINK = 'https://www.tiktok.com/@u/video/7234567890123456789';

async function addChannel(h: Harness, chatId: number, title: string, active = true): Promise<number> {
  const id = await h.app().channels.create({ chatId, title, inviteUrl: `https://t.me/${title.toLowerCase().replace(/\W/g, '')}` }, h.clock.now);
  if (!active) await h.app().channels.update(id, { isActive: false });
  return id;
}

async function jobs(h: Harness): Promise<number> {
  return (await h.app().db.first<{ c: number }>('SELECT COUNT(*) AS c FROM downloads'))?.c ?? 0;
}

describe('forced subscription', () => {
  it('lets users through when there are no channels', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    assert.equal(await jobs(h), 1);
  });

  it('blocks a non-subscribed user, shows join buttons for every missing channel and does not call the resolver', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    await addChannel(h, CHANNEL_B, 'Second');
    await h.say(ALICE, LINK);
    const text = h.tg.lastText(ALICE);
    assert.ok(text.includes('يجب الاشتراك في قنواتنا أولًا'));
    const buttons = h.tg.lastKeyboard(ALICE)!.inline_keyboard.flat();
    assert.deepEqual(buttons.filter((b) => b.url).map((b) => b.url), ['https://t.me/first', 'https://t.me/second']);
    assert.ok(buttons.some((b) => b.callback_data === 's:check' && b.text.includes('التحقق من الاشتراك')));
    assert.equal(await jobs(h), 0);
    assert.equal(h.resolver.calls.length, 0);
  });

  it('shows only the channels that are still missing', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    await addChannel(h, CHANNEL_B, 'Second');
    h.tg.setMember(CHANNEL_A, ALICE, 'member');
    await h.say(ALICE, LINK);
    const urls = h.tg.lastKeyboard(ALICE)!.inline_keyboard.flat().filter((b) => b.url).map((b) => b.url);
    assert.deepEqual(urls, ['https://t.me/second']);
  });

  it('the check button verifies REAL membership: pressing it without joining does nothing', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    await h.say(ALICE, LINK);
    h.tg.clear();
    await h.press(ALICE, 's:check');
    assert.equal(h.lastAnswer()?.alert, true);
    assert.ok(h.lastAnswer()?.text?.includes('لم تشترك'));
    assert.equal(await jobs(h), 0);
    assert.equal(h.resolver.calls.length, 0);
  });

  it('after joining, the check button resumes the ORIGINAL request without resending the link', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    await addChannel(h, CHANNEL_B, 'Second');
    await h.say(ALICE, LINK);
    h.tg.setMember(CHANNEL_A, ALICE, 'member');
    h.tg.setMember(CHANNEL_B, ALICE, 'administrator');
    h.tg.clear();
    await h.press(ALICE, 's:check');
    assert.equal(await jobs(h), 1, 'the pending link became a job');
    assert.equal(h.resolver.calls.length, 1);
    assert.equal(h.resolver.calls[0]?.url, LINK);
    const all = h.tg.log.map((e) => e.text ?? '').join('\n');
    assert.ok(all.includes('تم التحقق من اشتراكك'));
    const cardCallbacks = h.tg.log.flatMap((e) => callbacksOf(e.keyboard));
    assert.ok(cardCallbacks.some((c) => /^d:\d+:v$/.test(c)), 'the download card was shown');
  });

  it('a pending request can be resumed only once (double click on the check button)', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    await h.say(ALICE, LINK);
    h.tg.setMember(CHANNEL_A, ALICE, 'member');
    await h.press(ALICE, 's:check');
    await h.press(ALICE, 's:check');
    assert.equal(await jobs(h), 1);
    assert.ok(h.tg.lastText(ALICE).includes('أرسل الآن رابط'));
  });

  it('verifying without a pending request just confirms the subscription', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    h.tg.setMember(CHANNEL_A, ALICE, 'member');
    await h.say(ALICE, '/start');
    await h.press(ALICE, 's:check');
    assert.ok(h.tg.lastText(ALICE).includes('تم التحقق من اشتراكك بنجاح'));
    assert.equal(await jobs(h), 0);
  });

  it('a pending request expires after an hour', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    await h.say(ALICE, LINK);
    h.tg.setMember(CHANNEL_A, ALICE, 'member');
    h.advance(3601);
    await h.press(ALICE, 's:check');
    assert.equal(await jobs(h), 0);
  });

  it('subscription state is per user (one user joining does not unlock another)', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    h.tg.setMember(CHANNEL_A, ALICE, 'member');
    await h.say(ALICE, LINK);
    await h.say(BOB, LINK);
    assert.equal(await jobs(h), 1);
    assert.ok(h.tg.lastText(BOB).includes('يجب الاشتراك'));
  });

  it('treats left / kicked / restricted(non-member) as unsubscribed and restricted(member) as subscribed', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    const app = h.app();
    for (const [status, expected] of [['left', false], ['kicked', false], ['member', true], ['administrator', true], ['creator', true]] as const) {
      h.tg.setMember(CHANNEL_A, 5000, status);
      assert.equal((await app.subscription.check(5000)).ok, expected, status);
    }
    h.tg.getChatMember = async () => ({ status: 'restricted', is_member: true, user: { id: 1 } });
    assert.equal((await app.subscription.check(1)).ok, true);
    h.tg.getChatMember = async () => ({ status: 'restricted', is_member: false, user: { id: 1 } });
    assert.equal((await app.subscription.check(1)).ok, false);
  });

  it('inactive channels and a globally disabled setting are ignored', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First', false);
    await h.say(ALICE, LINK);
    assert.equal(await jobs(h), 1);
    await addChannel(h, CHANNEL_B, 'Second');
    await h.app().settings.set('force_sub_enabled', '0');
    await h.say(BOB, LINK);
    assert.equal(await jobs(h), 2);
  });

  it('does not lock users out when the bot cannot verify a channel, and alerts the owner once', async () => {
    const h = await createHarness();
    const id = await addChannel(h, CHANNEL_A, 'First');
    h.tg.memberErrors.set(CHANNEL_A, new TelegramApiError('getChatMember', 400, 'Bad Request: chat not found'));
    await h.say(ALICE, LINK);
    assert.equal(await jobs(h), 1, 'user is not blocked by a broken channel');
    const alerts = h.tg.texts(OWNER).filter((t) => t.includes('تنبيه الاشتراك الإجباري'));
    assert.equal(alerts.length, 1);
    assert.ok(alerts[0]?.includes('First'));
    const ch = await h.app().channels.get(id);
    assert.equal(ch?.bot_ok, 0);
    await h.say(BOB, LINK);
    assert.equal(h.tg.texts(OWNER).filter((t) => t.includes('تنبيه الاشتراك الإجباري')).length, 1, 'alert is throttled');
    h.advance(7 * 3600);
    await h.say(2003, LINK);
    assert.equal(h.tg.texts(OWNER).filter((t) => t.includes('تنبيه الاشتراك الإجباري')).length, 2, 'alert repeats after the throttle window');
  });

  it('invalid links are rejected before asking the user to subscribe', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'First');
    await h.say(ALICE, 'https://169.254.169.254/latest/meta-data');
    assert.ok(!h.tg.lastText(ALICE).includes('يجب الاشتراك'));
    assert.ok(h.tg.lastText(ALICE).includes('غير مسموح'));
  });

  it('button texts are in Arabic and use the channel title', async () => {
    const h = await createHarness();
    await addChannel(h, CHANNEL_A, 'Awesome Channel');
    await h.say(ALICE, LINK);
    assert.ok(buttonTexts(h.tg.lastKeyboard(ALICE)).includes('📢 الاشتراك في Awesome Channel'));
  });
});
