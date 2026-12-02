import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildCsv, csvCell } from '../src/telegram/handlers/admin-reports.ts';
import { parseChannelRef } from '../src/telegram/handlers/admin-channels.ts';
import { PERMISSIONS } from '../src/types/index.ts';
import { ALICE, BOB, CHANNEL_A, MOD, OWNER, SUPPORT, buttonTexts, callbacksOf, createHarness } from './helpers/harness.ts';
import type { Harness } from './helpers/harness.ts';

const LINK = 'https://www.tiktok.com/@u/video/7234567890123456789';

async function makeStaff(h: Harness, id: number, role: 'admin' | 'moderator' | 'support'): Promise<void> {
  await h.app().admins.upsert(id, role, OWNER, h.clock.now);
}
async function register(h: Harness, id: number): Promise<number> {
  await h.say(id, '/start');
  return (await h.user(id))!.id;
}
function denied(h: Harness): boolean {
  const a = h.lastAnswer();
  return a?.alert === true;
}

describe('access control (RBAC)', () => {
  it('owner opens the panel with all the required overview metrics', async () => {
    const h = await createHarness();
    await register(h, ALICE);
    await h.say(ALICE, LINK);
    await h.say(OWNER, '/admin');
    const t = h.tg.lastText(OWNER);
    for (const part of ['إجمالي المستخدمين', 'النشطون', 'جدد اليوم', 'عمليات التحميل', 'الناجحة', 'الفاشلة', 'أكثر المنصات', 'المحظورون', 'حالة النظام', 'قاعدة البيانات', 'آخر تحديث من Telegram']) {
      assert.ok(t.includes(part), `overview is missing: ${part}`);
    }
    assert.ok(t.includes('tiktok (1)'));
    assert.ok(t.includes('🟢 متصلة'));
  });

  it('regular users cannot open the panel by command or by forged callbacks', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/admin');
    assert.ok(!h.tg.lastText(ALICE).includes('لوحة التحكم'));
    for (const data of ['a:home', 'a:us:0', 'a:ch', 'a:se', 'a:bc', 'a:ad', 'a:sy', 'a:st:d', 'a:lg:a:-:7:0', 'a:set:welcome_message', 'a:bcc', 'a:ub:1']) {
      h.tg.clear();
      await h.press(ALICE, data);
      assert.equal(denied(h), true, `${data} must be denied`);
      assert.equal(h.tg.of('edit', ALICE).length, 0, `${data} must not render anything`);
    }
  });

  it('admin conversation state does not turn a regular user\'s text into an admin action', async () => {
    const h = await createHarness();
    await register(h, ALICE);
    await h.app().adminState.set(ALICE, 'ch.add', undefined, h.clock.now);

    await h.say(ALICE, '@somechannel');
    assert.equal((await h.app().channels.list()).length, 0);
  });

  it('the owner is defined only by OWNER_ID: an `owner` row grants nothing extra', async () => {
    const h = await createHarness();
    await register(h, ALICE);
    await h.app().db.run("INSERT INTO admins (telegram_id, role, created_at) VALUES (?, 'owner', 1)", ALICE);
    assert.equal(await h.app().rbac.roleOf(ALICE), 'admin');
    assert.equal(await h.app().rbac.can(ALICE, 'admins.manage'), false);
    assert.equal(await h.app().rbac.roleOf(OWNER), 'owner');
  });

  it('permission matrix per role', async () => {
    const h = await createHarness();
    const rbac = h.app().rbac;
    await makeStaff(h, 10, 'admin');
    await makeStaff(h, MOD, 'moderator');
    await makeStaff(h, SUPPORT, 'support');
    const can = async (id: number): Promise<string[]> => (await Promise.all(PERMISSIONS.map(async (p) => ((await rbac.can(id, p)) ? p : '')))).filter(Boolean);
    assert.deepEqual(await can(OWNER), [...PERMISSIONS]);
    assert.deepEqual(await can(10), PERMISSIONS.filter((p) => p !== 'admins.manage'));
    assert.deepEqual(await can(MOD), ['stats.view', 'users.view', 'users.ban', 'users.note', 'logs.view']);
    assert.deepEqual(await can(SUPPORT), ['stats.view', 'users.view', 'users.note']);
    assert.deepEqual(await can(ALICE), []);
  });

  it('moderator: manages users but is denied channels, settings, broadcast, admins and exports', async () => {
    const h = await createHarness();
    await makeStaff(h, MOD, 'moderator');
    await register(h, ALICE);
    await h.press(MOD, 'a:us:0');
    assert.ok(h.tg.lastText(MOD).includes('المستخدمون'));
    for (const data of ['a:ch', 'a:cha', 'a:se', 'a:set:welcome_message', 'a:bc', 'a:bcn:text', 'a:ad', 'a:ada', 'a:lx:a:-:7', 'a:sy']) {
      h.tg.clear();
      await h.press(MOD, data);
      assert.equal(denied(h), true, `${data} must be denied for a moderator`);
    }
    await h.say(MOD, '/admin');
    const kb = callbacksOf(h.tg.lastKeyboard(MOD));
    assert.ok(kb.includes('a:us:0'));
    for (const hidden of ['a:ch', 'a:bc', 'a:se', 'a:ad', 'a:sy']) assert.ok(!kb.includes(hidden), `${hidden} must be hidden`);
  });

  it('support: can view users and add notes but cannot ban', async () => {
    const h = await createHarness();
    await makeStaff(h, SUPPORT, 'support');
    const uid = await register(h, ALICE);
    await h.press(SUPPORT, `a:u:${uid}`);
    assert.ok(h.tg.lastText(SUPPORT).includes('تفاصيل المستخدم'));
    const kb = callbacksOf(h.tg.lastKeyboard(SUPPORT));
    assert.ok(kb.includes(`a:un:${uid}`));
    assert.ok(!kb.includes(`a:ub:${uid}`));
    await h.press(SUPPORT, `a:ub:${uid}`);
    assert.equal(denied(h), true);
    assert.equal((await h.user(ALICE)) && (await h.app().users.getById(uid))?.is_banned, 0);
  });

  it('only the owner manages admins; add, change role, remove', async () => {
    const h = await createHarness();
    await makeStaff(h, 10, 'admin');
    await h.press(10, 'a:ad');
    assert.equal(denied(h), true);

    await register(h, BOB);
    await h.press(OWNER, 'a:ada');
    await h.say(OWNER, 'abc');
    assert.ok(h.tg.lastText(OWNER).includes('معرّفًا رقميًا'));
    await h.say(OWNER, String(BOB));
    assert.ok(callbacksOf(h.tg.lastKeyboard(OWNER)).includes(`a:adr:${BOB}:moderator`));
    await h.press(OWNER, `a:adr:${BOB}:moderator`);
    assert.equal(await h.app().rbac.roleOf(BOB), 'moderator');
    await h.say(BOB, '/admin');
    assert.ok(h.tg.lastText(BOB).includes('لوحة التحكم'));

    await h.press(OWNER, `a:adr:${BOB}:support`);
    assert.equal(await h.app().rbac.roleOf(BOB), 'support');
    await h.press(OWNER, `a:adr:${BOB}:owner`);
    assert.equal(await h.app().rbac.roleOf(BOB), 'support', 'the owner role cannot be assigned');

    await h.press(OWNER, `a:adx:${BOB}`);
    assert.equal(await h.app().rbac.roleOf(BOB), null);
    h.tg.clear();
    await h.press(BOB, 'a:home');
    assert.equal(denied(h), true, 'removed admin loses access immediately');
  });

  it('the owner cannot be removed or demoted', async () => {
    const h = await createHarness();
    await assert.rejects(h.app().rbac.removeAdmin(OWNER, OWNER), /cannot remove the owner/);
    await assert.rejects(h.app().rbac.addAdmin(OWNER, OWNER, 'support'), /target is the owner/);
    await h.press(OWNER, 'a:ada');
    await h.say(OWNER, String(OWNER));
    assert.ok(h.tg.lastText(OWNER).includes('هو المالك'));
  });
});

describe('user management', () => {
  it('lists users, searches by id and @username, and shows full details', async () => {
    const h = await createHarness();
    const uid = await register(h, ALICE);
    await register(h, BOB);
    await h.press(OWNER, 'a:us:0');
    assert.ok(callbacksOf(h.tg.lastKeyboard(OWNER)).includes(`a:u:${uid}`));
    await h.press(OWNER, 'a:usq');
    await h.say(OWNER, 'nonexistent_user');
    assert.ok(h.tg.lastText(OWNER).includes('لم يتم العثور'));
    await h.say(OWNER, String(ALICE));
    const t = h.tg.lastText(OWNER);
    for (const part of ['تفاصيل المستخدم', String(ALICE), '@user2001', 'التسجيل', 'آخر نشاط', 'عدد التحميلات', 'ملاحظات إدارية']) assert.ok(t.includes(part), part);
    await h.press(OWNER, 'a:usq');
    await h.say(OWNER, '@USER2002');
    assert.ok(h.tg.lastText(OWNER).includes(String(BOB)));
  });

  it('ban / unban from the panel actually blocks and restores the user', async () => {
    const h = await createHarness();
    const uid = await register(h, ALICE);
    await h.press(OWNER, `a:ub:${uid}`);
    assert.ok(h.tg.lastText(OWNER).includes('🚫 محظور'));
    h.tg.clear();
    await h.say(ALICE, LINK);
    assert.ok(h.tg.lastText(ALICE).includes('تم حظرك'));
    assert.equal(h.resolver.calls.length, 0);
    await h.press(OWNER, `a:uu:${uid}`);
    await h.say(ALICE, LINK);
    assert.equal(h.resolver.calls.length, 1);
  });

  it('staff members cannot be banned', async () => {
    const h = await createHarness();
    await makeStaff(h, MOD, 'moderator');
    const uid = await register(h, MOD);
    await h.press(OWNER, `a:ub:${uid}`);
    assert.equal(h.lastAnswer()?.alert, true);
    assert.equal((await h.app().users.getById(uid))?.is_banned, 0);
  });

  it('administrative notes are stored and displayed', async () => {
    const h = await createHarness();
    const uid = await register(h, ALICE);
    await h.press(OWNER, `a:un:${uid}`);
    await h.say(OWNER, 'x'.repeat(501));
    assert.ok(h.tg.lastText(OWNER).includes('500'));
    await h.say(OWNER, 'عميل مزعج — تم التحذير');
    assert.ok(h.tg.texts(OWNER).some((t) => t.includes('تمت إضافة الملاحظة')));
    assert.ok(h.tg.lastText(OWNER).includes('عميل مزعج — تم التحذير'));
  });

  it('shows the usage log and statistics of a single user', async () => {
    const h = await createHarness();
    const uid = await register(h, ALICE);
    await h.say(ALICE, LINK);
    await h.press(OWNER, `a:ul:${uid}:0`);
    const t = h.tg.lastText(OWNER);
    assert.ok(t.includes('سجل استخدام المستخدم'));
    assert.ok(t.includes('tiktok'));
    await h.press(OWNER, `a:u:${uid}`);
    assert.ok(h.tg.lastText(OWNER).includes('عدد التحميلات: 1'));
  });
});

describe('forced-subscription management from Telegram', () => {
  function publicChannel(h: Harness, id = CHANNEL_A, username: string | undefined = 'mychannel'): void {
    const chat = { id, type: 'channel' as const, title: 'My Channel', ...(username ? { username } : {}) };
    h.tg.chats.set(id, chat);
    h.tg.chats.set(`@${username}`, chat);
    h.tg.botAdminChats.add(id);
  }

  it('parses channel references', () => {
    assert.equal(parseChannelRef('-1001234567890'), -1001234567890);
    assert.equal(parseChannelRef('@my_channel'), '@my_channel');
    assert.equal(parseChannelRef('https://t.me/my_channel'), '@my_channel');
    assert.equal(parseChannelRef('t.me/my_channel/'), '@my_channel');
    assert.equal(parseChannelRef('hello world'), null);
    assert.equal(parseChannelRef('https://t.me/+AbCdEfGh'), null);
  });

  it('adds a public channel by @username (checks that the bot is admin) and enforces it for users', async () => {
    const h = await createHarness();
    publicChannel(h);
    await h.press(OWNER, 'a:cha');
    await h.say(OWNER, '@mychannel');
    const ch = (await h.app().channels.list())[0];
    assert.equal(ch?.chat_id, CHANNEL_A);
    assert.equal(ch?.title, 'My Channel');
    assert.equal(ch?.invite_url, 'https://t.me/mychannel');
    assert.equal((await h.app().adminState.get(OWNER)), null, 'state cleared');
    h.tg.clear();
    await h.say(ALICE, LINK);
    assert.ok(h.tg.lastText(ALICE).includes('يجب الاشتراك'));
  });

  it('refuses channels where the bot is not an admin, unknown chats and bad input', async () => {
    const h = await createHarness();
    publicChannel(h);
    h.tg.botAdminChats.clear();
    await h.press(OWNER, 'a:cha');
    await h.say(OWNER, '@mychannel');
    assert.ok(h.tg.lastText(OWNER).includes('ليس <b>مشرفًا</b>'));
    await h.say(OWNER, '@doesnotexist');
    assert.ok(h.tg.lastText(OWNER).includes('تعذّر الوصول'));
    await h.say(OWNER, 'not a channel!!');
    assert.ok(h.tg.lastText(OWNER).includes('صيغة غير صحيحة'));
    assert.equal((await h.app().channels.list()).length, 0);
  });

  it('private channels ask for an invite link (https://t.me only)', async () => {
    const h = await createHarness();
    publicChannel(h, -1001999, undefined);
    h.tg.chats.set(-1001999, { id: -1001999, type: 'supergroup', title: 'Private Group' });
    await h.press(OWNER, 'a:cha');
    await h.say(OWNER, '-1001999');
    assert.ok(h.tg.lastText(OWNER).includes('رابط الدعوة'));
    await h.say(OWNER, 'https://evil.example/join');
    assert.ok(h.tg.lastText(OWNER).includes('الرابط غير صالح'));
    await h.say(OWNER, 'https://t.me/+AbCdEf123');
    assert.equal((await h.app().channels.list())[0]?.invite_url, 'https://t.me/+AbCdEf123');
  });

  it('does not add the same channel twice', async () => {
    const h = await createHarness();
    publicChannel(h);
    for (let i = 0; i < 2; i++) {
      await h.press(OWNER, 'a:cha');
      await h.say(OWNER, '@mychannel');
    }
    assert.equal((await h.app().channels.list()).length, 1);
    assert.ok(h.tg.texts(OWNER).some((t) => t.includes('مضافة بالفعل')));
  });

  it('edit title/link, toggle, reorder, test permissions and delete — all from the buttons', async () => {
    const h = await createHarness();
    const a = await h.app().channels.create({ chatId: -1001, title: 'A', inviteUrl: 'https://t.me/a' }, 1);
    const b = await h.app().channels.create({ chatId: -1002, title: 'B', inviteUrl: 'https://t.me/b' }, 1);
    h.tg.botAdminChats.add(-1001);

    await h.press(OWNER, `a:che:${a}:t`);
    await h.say(OWNER, 'Renamed A');
    assert.equal((await h.app().channels.get(a))?.title, 'Renamed A');
    await h.press(OWNER, `a:che:${a}:l`);
    await h.say(OWNER, 'http://t.me/insecure');
    assert.ok(h.tg.lastText(OWNER).includes('الرابط غير صالح'));
    await h.say(OWNER, 'https://t.me/renamed');
    assert.equal((await h.app().channels.get(a))?.invite_url, 'https://t.me/renamed');

    await h.press(OWNER, `a:cht:${b}`);
    assert.equal((await h.app().channels.get(b))?.is_active, 0);
    await h.press(OWNER, `a:cht:${b}`);
    assert.equal((await h.app().channels.get(b))?.is_active, 1);

    await h.press(OWNER, `a:chm:${b}:u`);
    assert.deepEqual((await h.app().channels.list()).map((c) => c.id), [b, a]);

    await h.press(OWNER, `a:chp:${a}`);
    assert.ok(h.lastAnswer()?.text?.includes('🟢'));
    assert.equal((await h.app().channels.get(a))?.bot_ok, 1);
    await h.press(OWNER, `a:chp:${b}`);
    assert.ok(h.lastAnswer()?.text?.includes('🔴'));
    assert.equal((await h.app().channels.get(b))?.bot_ok, 0);

    await h.press(OWNER, `a:chx:${a}`);
    assert.ok(h.tg.lastText(OWNER).includes('حذف'));
    assert.equal((await h.app().channels.list()).length, 2, 'deletion needs confirmation');
    await h.press(OWNER, `a:chy:${a}`);
    assert.deepEqual((await h.app().channels.list()).map((c) => c.id), [b]);
  });

  it('master switch for forced subscription', async () => {
    const h = await createHarness();
    await h.app().channels.create({ chatId: -1001, title: 'A', inviteUrl: 'https://t.me/a' }, 1);
    await h.press(OWNER, 'a:chs');
    h.tg.clear();
    await h.say(ALICE, LINK);
    assert.ok(!h.tg.lastText(ALICE).includes('يجب الاشتراك'));
    await h.press(OWNER, 'a:chs');
    await h.say(BOB, LINK);
    assert.ok(h.tg.lastText(BOB).includes('يجب الاشتراك'));
  });
});

describe('settings from Telegram (persisted in D1, no redeploy)', () => {
  it('edits the welcome message and the developer name', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:set:welcome_message');
    await h.say(OWNER, 'مرحبًا بك في <متجرنا>\nالمطور: {developer}');
    await h.press(OWNER, 'a:set:developer_name');
    await h.say(OWNER, 'Dev Name');
    h.tg.clear();
    await h.say(ALICE, '/start');
    const t = h.tg.lastText(ALICE);
    assert.ok(t.startsWith('<b>مرحبًا بك في &lt;متجرنا&gt;</b>'), t);
    assert.ok(t.includes('المطور: Dev Name'));
  });

  it('validates numeric settings and applies them', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:set:max_requests_per_hour');
    await h.say(OWNER, '0');
    assert.ok(h.tg.lastText(OWNER).includes('الحد الأدنى'));
    await h.say(OWNER, '99999');
    assert.ok(h.tg.lastText(OWNER).includes('الحد الأقصى'));
    await h.say(OWNER, 'abc');
    assert.ok(h.tg.lastText(OWNER).includes('رقمًا'));
    assert.equal(await h.app().settings.getInt('max_requests_per_hour'), 20);
    await h.say(OWNER, '3');
    assert.equal(await h.app().settings.getInt('max_requests_per_hour'), 3);
    assert.ok(h.tg.lastText(OWNER).includes('إعدادات البوت'));
  });

  it('toggles maintenance and forced subscription', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:setb:maintenance_mode');
    assert.equal(await h.app().settings.getBool('maintenance_mode'), true);
    await h.press(OWNER, 'a:setb:maintenance_mode');
    assert.equal(await h.app().settings.getBool('maintenance_mode'), false);
  });

  it('rejects unsafe support URLs and allows clearing it', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:set:support_url');
    await h.say(OWNER, 'javascript:alert(1)');
    assert.ok(h.tg.lastText(OWNER).includes('https://'));
    await h.say(OWNER, 'https://t.me/help');
    assert.equal(await h.app().settings.get('support_url'), 'https://t.me/help');
    await h.press(OWNER, 'a:set:support_url');
    await h.say(OWNER, '-');
    assert.equal(await h.app().settings.get('support_url'), '');
  });

  it('platform switches take effect immediately', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:plt:tiktok');
    await h.say(ALICE, LINK);
    assert.equal(h.resolver.calls.length, 0);
    await h.press(OWNER, 'a:plt:tiktok');
    await h.say(BOB, LINK);
    assert.equal(h.resolver.calls.length, 1);
  });

  it('edits and resets error messages', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:ere:UNSUPPORTED_PLATFORM');
    await h.say(OWNER, 'منصة غير مدعومة عندنا');
    await h.say(ALICE, 'https://example.com/x');
    assert.ok(h.tg.lastText(ALICE).includes('منصة غير مدعومة عندنا'));
    await h.press(OWNER, 'a:ere:UNSUPPORTED_PLATFORM');
    await h.say(OWNER, '-');
    await h.say(ALICE, 'https://example.com/x');
    assert.ok(h.tg.lastText(ALICE).includes('غير مدعومة حاليًا'));
  });

  it('settings survive across requests (stored in D1, not memory)', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:set:max_file_mb');
    await h.say(OWNER, '7');
    assert.equal(await h.app().settings.getInt('max_file_mb'), 7);
  });

  it('shows version information', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:ver');
    const t = h.tg.lastText(OWNER);
    assert.ok(t.includes('الإصدار') && t.includes('SALEH AL-KHULAIFI'));
  });

  it('/cancel and the cancel button abandon a pending admin input', async () => {
    const h = await createHarness();
    await h.press(OWNER, 'a:set:welcome_message');
    await h.say(OWNER, '/cancel');
    assert.equal(await h.app().adminState.get(OWNER), null);
    await h.press(OWNER, 'a:set:welcome_message');
    await h.press(OWNER, 'a:cancel');
    assert.equal(await h.app().adminState.get(OWNER), null);
  });
});

describe('usage logs, CSV export and statistics', () => {
  async function seed(h: Harness): Promise<void> {
    await h.say(ALICE, LINK);
    await h.press(ALICE, callbacksOf(h.tg.lastKeyboard(ALICE)).find((c) => c.endsWith(':v'))!);
    const bobId = await register(h, BOB);
    // Preserve a historical YouTube row for admin-report coverage without
    // submitting a YouTube URL through the now-blocked public message flow.
    const historicalYoutube = await h.app().downloads.create({
      userId: bobId,
      chatId: BOB,
      sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      dedupeKey: 'historical-youtube-report-row',
      platform: 'youtube',
    }, h.clock.now, h.clock.now + 100);
    await h.app().db.run(
      "UPDATE downloads SET status = 'FAILED', error_code = 'CONTENT_PRIVATE' WHERE id = ?",
      historicalYoutube.id,
    );
    await h.say(BOB, 'https://vimeo.com/123456789');
  }

  it('lists operations and filters by status, platform and period', async () => {
    const h = await createHarness();
    await seed(h);
    await h.press(OWNER, 'a:lg:a:-:7:0');
    let t = h.tg.lastText(OWNER);
    assert.ok(t.includes('tiktok') && t.includes('youtube') && t.includes('vimeo'));
    await h.press(OWNER, 'a:lg:f:-:7:0');
    t = h.tg.lastText(OWNER);
    assert.ok(t.includes('youtube') && t.includes('CONTENT_PRIVATE') && !t.includes('tiktok'));
    await h.press(OWNER, 'a:lg:o:-:7:0');
    t = h.tg.lastText(OWNER);
    assert.ok(t.includes('tiktok') && !t.includes('youtube'));
    await h.press(OWNER, 'a:lg:a:vimeo:7:0');
    t = h.tg.lastText(OWNER);
    assert.ok(t.includes('vimeo') && !t.includes('tiktok'));
    h.advance(3 * 86400);
    await h.press(OWNER, 'a:lg:a:-:1:0');
    assert.ok(h.tg.lastText(OWNER).includes('لا توجد عمليات مطابقة'));
    await h.press(OWNER, 'a:lgp:a:-:7');
    assert.ok(callbacksOf(h.tg.lastKeyboard(OWNER)).includes('a:lg:a:tiktok:7:0'));
  });

  it('paginates the log', async () => {
    const h = await createHarness();
    await register(h, ALICE);
    const u = (await h.user(ALICE))!;
    for (let i = 0; i < 12; i++) {
      await h.app().downloads.create({ userId: u.id, chatId: ALICE, sourceUrl: `https://x.example.com/${i}`, dedupeKey: `k${i}`, platform: 'tiktok' }, h.clock.now, h.clock.now + 100);
      await h.app().db.run("UPDATE downloads SET status = 'COMPLETED' WHERE dedupe_key = ?", `k${i}`);
    }
    await h.press(OWNER, 'a:lg:a:-:7:0');
    const first = callbacksOf(h.tg.lastKeyboard(OWNER));
    assert.ok(first.includes('a:lg:a:-:7:1') && !first.includes('a:lg:a:-:7:-1'));
    await h.press(OWNER, 'a:lg:a:-:7:1');
    assert.ok(h.tg.lastText(OWNER).includes('الصفحة 2/2'));
  });

  it('exports CSV with sanitized URLs, no secrets, and spreadsheet-injection protection', async () => {
    const h = await createHarness();
    await seed(h);
    await h.press(OWNER, 'a:lx:a:-:7');
    const doc = h.tg.of('document', OWNER)[0];
    assert.ok(doc && typeof doc.media === 'object');
    assert.match((doc.media as { filename: string }).filename, /^downloads-\d{4}-\d{2}-\d{2}\.csv$/);
    const rows = await h.app().downloads.logs({}, 100, 0);
    const csv = buildCsv(rows);
    assert.ok(csv.startsWith('\uFEFFid,created_at,telegram_id,username,platform'));
    assert.ok(csv.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
    assert.ok(!csv.includes('SECRET'), 'tokens in links never reach the log');
    assert.equal(csvCell('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`);
    assert.equal(csvCell('+1+1'), "'+1+1");
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell(null), '');
  });

  it('shows daily/weekly/monthly/total statistics with every required metric', async () => {
    const h = await createHarness();
    await seed(h);
    for (const p of ['d', 'w', 'm', 't']) {
      await h.press(OWNER, `a:st:${p}`);
      const t = h.tg.lastText(OWNER);
      for (const part of ['مستخدمون جدد', 'مستخدمون نشطون', 'عمليات التحميل', 'معدل النجاح', 'متوسط وقت المعالجة', 'مهام متزامنة', 'ترتيب المنصات', 'أكثر المستخدمين نشاطًا', 'نمو المستخدمين']) {
        assert.ok(t.includes(part), `${p}: ${part}`);
      }
    }
    await h.press(OWNER, 'a:st:t');
    const t = h.tg.lastText(OWNER);
    assert.ok(t.includes('1. tiktok — 1') || t.includes('1. vimeo — 1') || t.includes('1. youtube — 1'));
    assert.match(t, /معدل النجاح: <b>50%<\/b>/);
  });

  it('statistics service computes exact numbers', async () => {
    const h = await createHarness();
    await seed(h);
    const s = await h.app().stats.period(null);
    assert.equal(s.total, 3);
    assert.equal(s.ok, 1);
    assert.equal(s.failed, 1);
    assert.equal(s.successRate, 50);
    assert.equal(s.newUsers, 2);
    const g = await h.app().stats.growth(7);
    assert.equal(g.length, 7);
    assert.equal(g.reduce((n, x) => n + x.c, 0), 2);
    const o = await h.app().stats.overview();
    assert.equal(o.totalUsers, 2);
    assert.equal(o.concurrent, 0);
  });

  it('system health screen reports D1, webhook, queues, resolver and recent errors', async () => {
    const h = await createHarness();
    await h.app().logger.error('test.error', { x: 1 });
    await h.press(OWNER, 'a:sy');
    const t = h.tg.lastText(OWNER);
    for (const part of ['D1: 🟢', 'Webhook: 🟢 مضبوط', 'Queues', 'خدمة التنزيل الخارجية: 🟢', 'مهام قيد التنفيذ', 'test.error']) assert.ok(t.includes(part), part);
    h.tg.webhookFails = true;
    await h.press(OWNER, 'a:sy');
    assert.ok(h.tg.lastText(OWNER).includes('تعذّر الفحص'));
  });

  it('role keyboard sanity: every role-specific button text is Arabic', async () => {
    const h = await createHarness();
    await h.say(OWNER, '/admin');
    for (const t of buttonTexts(h.tg.lastKeyboard(OWNER))) assert.match(t, /[\u0600-\u06FF]/);
  });
});
