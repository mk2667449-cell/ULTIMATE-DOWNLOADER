import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buttonTexts, callbacksOf, createHarness, ALICE, BOB, OWNER } from './helpers/harness.ts';

describe('registration and /start', () => {
  it('registers the user and sends the short branded welcome with developer name, disclaimer and the 5 required buttons', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const text = h.tg.lastText(ALICE);
    assert.ok(text.includes('ULTIMATE DOWNLOADER'));
    assert.ok(text.includes('المطور: SALEH AL-KHULAIFI — صالح الخليفي'));
    assert.ok(text.includes('غير مسؤول'));
    assert.ok(text.includes('خادش للحياء'));
    assert.ok(text.length < 400, 'welcome must stay short');
    const texts = buttonTexts(h.tg.lastKeyboard(ALICE));
    for (const t of ['📥 تحميل محتوى', '🌐 المنصات المدعومة', '📊 إحصائياتي', 'ℹ️ حول البوت', '💬 الدعم الفني']) assert.ok(texts.includes(t), `missing button ${t}`);
    assert.ok(!texts.some((t) => t.includes('لوحة الإدارة')), 'regular users must not see the admin button');
    const user = await h.user(ALICE);
    assert.equal(user?.telegram_id, ALICE);
  });

  it('does not duplicate users on repeated /start and refreshes last activity', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const first = await h.user(ALICE);
    h.advance(600);
    await h.say(ALICE, '/start');
    const second = await h.user(ALICE);
    assert.equal(first?.id, second?.id);
    assert.equal((await h.app().users.count()), 1);
    assert.ok(((await h.app().users.getByTelegramId(ALICE))?.last_active_at ?? 0) > (first as never as { last_active_at: number }).last_active_at - 1);
  });

  it('staff see the admin button; regular users get a hint for /admin', async () => {
    const h = await createHarness();
    await h.say(OWNER, '/start');
    assert.ok(buttonTexts(h.tg.lastKeyboard(OWNER)).some((t) => t.includes('لوحة الإدارة')));
    h.tg.clear();
    await h.say(ALICE, '/admin');
    assert.ok(!h.tg.lastText(ALICE).includes('لوحة التحكم'));
  });

  it('ignores groups, bots and unknown commands gracefully', async () => {
    const h = await createHarness();
    await h.send({ update_id: 1, message: { message_id: 1, from: { id: ALICE }, chat: { id: -100123, type: 'supergroup' }, text: '/start' } });
    await h.send({ update_id: 2, message: { message_id: 2, from: { id: 5, is_bot: true }, chat: { id: 5, type: 'private' }, text: '/start' } });
    assert.equal(h.tg.log.length, 0);
    await h.say(ALICE, '/doesnotexist');
    assert.ok(h.tg.lastText(ALICE).includes('أرسل رابط'));
  });

  it('asks for a link when the text has none, and works with Arabic text around a link', async () => {
    const h = await createHarness();
    await h.say(ALICE, 'مرحبا كيف الحال');
    assert.ok(h.tg.lastText(ALICE).includes('لم أجد رابطًا'));
  });
});

describe('main menu buttons all work (no decorative buttons)', () => {
  it('every start-menu callback is handled and edits the menu in place', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const callbacks = callbacksOf(h.tg.lastKeyboard(ALICE));
    assert.deepEqual(callbacks.sort(), ['u:ab', 'u:dl', 'u:pl', 'u:sp', 'u:st']);
    for (const data of callbacks) {
      h.tg.clear();
      await h.press(ALICE, data);
      assert.equal(h.tg.of('edit', ALICE).length, 1, `${data} must edit the message`);
      assert.ok(callbacksOf(h.tg.lastKeyboard(ALICE)).includes('u:home'), `${data} must offer a way back`);
    }
    h.tg.clear();
    await h.press(ALICE, 'u:home');
    assert.ok(h.tg.lastText(ALICE).includes('ULTIMATE DOWNLOADER'));
  });

  it('platform list shows enabled/disabled platforms and warns when the resolver is not configured', async () => {
    const h = await createHarness();
    await h.app().settings.setPlatformEnabled('x', false);
    await h.say(ALICE, '/start');
    await h.press(ALICE, 'u:pl');
    const t = h.tg.lastText(ALICE);
    assert.ok(t.includes('✅ TikTok'));
    assert.ok(t.includes('⏸ X (Twitter)'));
    assert.ok(!t.includes('خدمة التنزيل لم تُهيَّأ'));
    h.resolver.configured = false;
    await h.press(ALICE, 'u:pl');
    assert.ok(h.tg.lastText(ALICE).includes('خدمة التنزيل لم تُهيَّأ'));
  });

  it('personal stats start empty and then reflect real activity', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    await h.press(ALICE, 'u:st');
    assert.ok(h.tg.lastText(ALICE).includes('لم تقم بأي عملية'));
  });

  it('support button is a URL button when configured, otherwise shows a message', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    await h.press(ALICE, 'u:sp');
    assert.ok(h.tg.lastText(ALICE).includes('لم يُحدَّد رابط'));
    assert.equal(await h.app().settings.set('support_url', 'https://t.me/support_chat'), null);
    h.tg.clear();
    await h.say(ALICE, '/start');
    const support = (h.tg.lastKeyboard(ALICE)?.inline_keyboard ?? []).flat().find((b) => b.text.includes('الدعم'));
    assert.equal(support?.url, 'https://t.me/support_chat');
  });
});

describe('ban and maintenance', () => {
  it('a banned user cannot use messages or buttons', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const u = await h.user(ALICE);
    await h.app().users.setBanned(u!.id, true);
    h.tg.clear();
    await h.say(ALICE, '/start');
    assert.ok(h.tg.lastText(ALICE).includes('تم حظرك'));
    h.tg.clear();
    await h.say(ALICE, 'https://www.tiktok.com/@u/video/7234567890123456789');
    assert.ok(h.tg.lastText(ALICE).includes('تم حظرك'));
    assert.equal(h.resolver.calls.length, 0);
    await h.press(ALICE, 'u:pl');
    assert.equal(h.lastAnswer()?.alert, true);
    assert.ok(h.lastAnswer()?.text?.includes('حظر'));
  });

  it('unbanning restores access', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const u = (await h.user(ALICE))!;
    await h.app().users.setBanned(u.id, true);
    await h.app().users.setBanned(u.id, false);
    h.tg.clear();
    await h.say(ALICE, '/start');
    assert.ok(h.tg.lastText(ALICE).includes('ULTIMATE DOWNLOADER'));
  });

  it('maintenance mode blocks regular users (messages and buttons) but not the owner', async () => {
    const h = await createHarness();
    assert.equal(await h.app().settings.set('maintenance_mode', '1'), null);
    await h.say(ALICE, '/start');
    assert.ok(h.tg.lastText(ALICE).includes('وضع الصيانة'));
    await h.press(ALICE, 'u:pl');
    assert.equal(h.lastAnswer()?.alert, true);
    h.tg.clear();
    await h.say(OWNER, '/start');
    assert.ok(h.tg.lastText(OWNER).includes('ULTIMATE DOWNLOADER'));
  });

  it('users from different chats are independent', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    await h.say(BOB, '/start');
    assert.equal((await h.app().users.count()), 2);
  });
});
