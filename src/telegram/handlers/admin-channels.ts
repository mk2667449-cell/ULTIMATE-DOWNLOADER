import type { App } from '../../app.ts';
import type { AdminStateRow } from '../../database/repositories/admin-state.repo.ts';
import type { ChannelRow } from '../../database/repositories/channels.repo.ts';
import { cancelKeyboard } from '../../keyboards/admin.keyboard.ts';
import { cb, kb } from '../../keyboards/common.ts';
import { TelegramApiError } from '../api.ts';
import { escapeHtml, formatDateTime, truncate } from '../../utils/html.ts';
import { isHttpsUrl } from '../../utils/validation.ts';
import type { TgMessage } from '../types.ts';
import { intArg, need } from './admin-core.ts';
import type { AdminCtx, AdminModule, Screen } from './admin-core.ts';

/** Accepts a numeric chat id, @username, t.me/username or https://t.me/username. */
export function parseChannelRef(input: string): number | string | null {
  const t = input.trim();
  if (/^-?\d{5,15}$/.test(t)) return Number(t);
  const m = /^(?:https?:\/\/)?(?:t\.me\/|telegram\.me\/)?@?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(t);
  return m ? `@${m[1]}` : null;
}

function isTelegramLink(url: string): boolean {
  if (!isHttpsUrl(url)) return false;
  const host = new URL(url).hostname.toLowerCase();
  return host === 't.me' || host === 'telegram.me';
}

function parseData<T>(raw: string | null): T | null {
  try {
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function listScreen(app: App): Promise<Screen> {
  const channels = await app.channels.list(false);
  const enabled = await app.settings.getBool('force_sub_enabled');
  const lines = channels.map((c, i) => {
    const health = c.bot_ok === null ? '⚪️' : c.bot_ok ? '🟢' : '🔴';
    return `${i + 1}. ${c.is_active ? '✅' : '⏸'} ${escapeHtml(truncate(c.title, 30))} ${health}`;
  });
  const active = channels.filter((c) => c.is_active).length;
  return {
    text: `📢 <b>الاشتراك الإجباري</b>\n\nالحالة العامة: ${enabled ? '🟢 مفعّل' : '🔴 معطّل'}\nعدد القنوات: ${channels.length} (النشطة: ${active})\n\n${lines.length ? lines.join('\n') : 'لا توجد قنوات بعد. أضف قناة للبدء.'}\n\n🟢 البوت مشرف | 🔴 مشكلة في الصلاحيات | ⚪️ لم تُفحص`,
    keyboard: kb(
      ...channels.map((c) => [cb(`${c.is_active ? '✅' : '⏸'} ${truncate(c.title, 28)}`, `a:chv:${c.id}`)]),
      [cb('➕ إضافة قناة', 'a:cha')],
      [cb(enabled ? '🔴 تعطيل الاشتراك الإجباري' : '🟢 تفعيل الاشتراك الإجباري', 'a:chs')],
      [cb('🔙 لوحة التحكم', 'a:home')],
    ),
  };
}

function detailScreen(c: ChannelRow): Screen {
  const health = c.bot_ok === null ? '⚪️ لم تُفحص' : c.bot_ok ? '🟢 البوت مشرف' : `🔴 مشكلة${c.last_error ? `: ${escapeHtml(c.last_error)}` : ''}`;
  return {
    text: `📢 <b>${escapeHtml(c.title)}</b>\n\n🆔 المعرّف: <code>${c.chat_id}</code>\n🔗 الرابط: ${escapeHtml(c.invite_url)}\n📌 الترتيب: ${c.position}\n🚦 الحالة: ${c.is_active ? '✅ نشطة' : '⏸ معطّلة'}\n🤖 صلاحية البوت: ${health}\n🕒 آخر فحص: ${formatDateTime(c.last_checked_at)}`,
    keyboard: kb(
      [cb(c.is_active ? '⏸ تعطيل' : '✅ تفعيل', `a:cht:${c.id}`), cb('🧪 اختبار الصلاحية', `a:chp:${c.id}`)],
      [cb('✏️ تعديل الاسم', `a:che:${c.id}:t`), cb('🔗 تعديل الرابط', `a:che:${c.id}:l`)],
      [cb('⬆️ للأعلى', `a:chm:${c.id}:u`), cb('⬇️ للأسفل', `a:chm:${c.id}:d`)],
      [cb('🗑 حذف', `a:chx:${c.id}`)],
      [cb('🔙 القنوات', 'a:ch')],
    ),
  };
}

async function showChannel(ctx: AdminCtx, id: number): Promise<void> {
  const c = await ctx.app.channels.get(id);
  if (!c) {
    await ctx.show(await listScreen(ctx.app));
    return;
  }
  await ctx.show(detailScreen(c));
}

async function createChannel(ctx: AdminCtx, chatId: number, title: string, inviteUrl: string): Promise<void> {
  const id = await ctx.app.channels.create({ chatId, title, inviteUrl }, ctx.app.now());
  await ctx.app.adminState.clear(ctx.staff.telegramId);
  await ctx.app.logger.info('admin.channel.added', { chatId, by: ctx.staff.telegramId });
  await ctx.say('✅ تمت إضافة القناة بنجاح.');
  await showChannel(ctx, id);
}

export const channelsModule: AdminModule = {
  async callback(ctx, parts) {
    const { app } = ctx;
    const [section, a1, a2] = parts;
    switch (section) {
      case 'ch':
        need(ctx, 'channels.manage');
        await ctx.answer();
        await ctx.show(await listScreen(app));
        return true;
      case 'chs': {
        need(ctx, 'channels.manage');
        const next = await app.settings.toggle('force_sub_enabled');
        await ctx.answer(next ? 'تم تفعيل الاشتراك الإجباري' : 'تم تعطيل الاشتراك الإجباري');
        await ctx.show(await listScreen(app));
        return true;
      }
      case 'cha':
        need(ctx, 'channels.manage');
        await ctx.answer();
        await app.adminState.set(ctx.staff.telegramId, 'ch.add', undefined, app.now());
        await ctx.say(
          '➕ <b>إضافة قناة</b>\n\n1) أضف البوت <b>مشرفًا</b> في القناة أو المجموعة.\n2) أرسل الآن <b>معرّف القناة</b> (مثل <code>-1001234567890</code>) أو <code>@username</code> الخاص بها.',
          cancelKeyboard(),
        );
        return true;
      case 'chv':
        need(ctx, 'channels.manage');
        await ctx.answer();
        await showChannel(ctx, intArg(a1));
        return true;
      case 'cht': {
        need(ctx, 'channels.manage');
        const c = await app.channels.get(intArg(a1));
        if (!c) {
          await ctx.answer('القناة غير موجودة.', true);
          return true;
        }
        await app.channels.update(c.id, { isActive: !c.is_active });
        await ctx.answer(c.is_active ? 'تم التعطيل' : 'تم التفعيل');
        await showChannel(ctx, c.id);
        return true;
      }
      case 'chm': {
        need(ctx, 'channels.manage');
        const id = intArg(a1);
        const moved = await app.channels.move(id, a2 === 'u' ? 'up' : 'down');
        await ctx.answer(moved ? 'تم تغيير الترتيب' : 'لا يمكن النقل أكثر');
        await showChannel(ctx, id);
        return true;
      }
      case 'chp': {
        need(ctx, 'channels.manage');
        const c = await app.channels.get(intArg(a1));
        if (!c) {
          await ctx.answer('القناة غير موجودة.', true);
          return true;
        }
        const r = await app.subscription.probe(c);
        await ctx.answer(r.ok ? '🟢 البوت مشرف ويستطيع التحقق من الأعضاء' : `🔴 ${r.error ?? 'فشل الاختبار'}`, true);
        await showChannel(ctx, c.id);
        return true;
      }
      case 'che': {
        need(ctx, 'channels.manage');
        const id = intArg(a1);
        const c = await app.channels.get(id);
        await ctx.answer();
        if (!c) return true;
        const field = a2 === 'l' ? 'link' : 'title';
        await app.adminState.set(ctx.staff.telegramId, `ch.${field}`, { id }, app.now());
        await ctx.say(field === 'title' ? '✏️ أرسل الاسم الجديد الذي سيظهر للمستخدمين.' : '🔗 أرسل رابط الاشتراك الجديد (https://t.me/...).', cancelKeyboard());
        return true;
      }
      case 'chx': {
        need(ctx, 'channels.manage');
        const c = await app.channels.get(intArg(a1));
        await ctx.answer();
        if (!c) return true;
        await ctx.show({
          text: `🗑 هل تريد حذف القناة <b>${escapeHtml(c.title)}</b> نهائيًا؟`,
          keyboard: kb([cb('🗑 نعم، احذف', `a:chy:${c.id}`), cb('↩️ تراجع', `a:chv:${c.id}`)]),
        });
        return true;
      }
      case 'chy': {
        need(ctx, 'channels.manage');
        const id = intArg(a1);
        const ok = await app.channels.remove(id);
        await app.logger.info('admin.channel.removed', { channelId: id, by: ctx.staff.telegramId });
        await ctx.answer(ok ? '🗑 تم الحذف' : 'غير موجودة');
        await ctx.show(await listScreen(app));
        return true;
      }
      default:
        return false;
    }
  },

  async input(ctx, msg: TgMessage, state: AdminStateRow) {
    const { app } = ctx;
    const text = (msg.text ?? '').trim();
    if (!state.state.startsWith('ch.')) return false;
    need(ctx, 'channels.manage');

    if (state.state === 'ch.add') {
      const ref = parseChannelRef(text);
      if (ref === null) {
        await ctx.say('⚠️ صيغة غير صحيحة. أرسل معرّفًا رقميًا مثل <code>-1001234567890</code> أو <code>@username</code>.', cancelKeyboard());
        return true;
      }
      let chat;
      try {
        chat = await app.tg.getChat(ref);
      } catch (e) {
        const why = e instanceof TelegramApiError ? e.description : 'خطأ غير معروف';
        await ctx.say(`❌ تعذّر الوصول إلى القناة: ${escapeHtml(why)}\nتأكد أن البوت عضو فيها.`, cancelKeyboard());
        return true;
      }
      if (chat.type === 'private') {
        await ctx.say('⚠️ هذا ليس قناة أو مجموعة.', cancelKeyboard());
        return true;
      }
      if (await app.channels.getByChatId(chat.id)) {
        await app.adminState.clear(ctx.staff.telegramId);
        await ctx.say('ℹ️ هذه القناة مضافة بالفعل.');
        return true;
      }
      try {
        const me = await app.tg.getMe();
        const member = await app.tg.getChatMember(chat.id, me.id);
        if (member.status !== 'administrator' && member.status !== 'creator') throw new Error('not admin');
      } catch {
        await ctx.say('❌ البوت ليس <b>مشرفًا</b> في هذه القناة، ولا يمكنه التحقق من الاشتراك. اجعله مشرفًا ثم أعد إرسال المعرّف.', cancelKeyboard());
        return true;
      }
      const title = chat.title ?? String(chat.id);
      if (chat.username) {
        await createChannel(ctx, chat.id, title, `https://t.me/${chat.username}`);
      } else {
        await app.adminState.set(ctx.staff.telegramId, 'ch.add.link', { chatId: chat.id, title }, app.now());
        await ctx.say('🔗 هذه قناة خاصة. أرسل <b>رابط الدعوة</b> الخاص بها (https://t.me/+...).', cancelKeyboard());
      }
      return true;
    }

    if (state.state === 'ch.add.link') {
      const data = parseData<{ chatId: number; title: string }>(state.data);
      if (!data) return false;
      if (!isTelegramLink(text)) {
        await ctx.say('⚠️ الرابط غير صالح. يجب أن يكون رابط t.me يبدأ بـ https://', cancelKeyboard());
        return true;
      }
      await createChannel(ctx, data.chatId, data.title, text);
      return true;
    }

    if (state.state === 'ch.title' || state.state === 'ch.link') {
      const data = parseData<{ id: number }>(state.data);
      if (!data) return false;
      if (state.state === 'ch.title') {
        if (!text || [...text].length > 60) {
          await ctx.say('⚠️ الاسم يجب أن يكون بين 1 و60 حرفًا.', cancelKeyboard());
          return true;
        }
        await app.channels.update(data.id, { title: text });
      } else {
        if (!isTelegramLink(text)) {
          await ctx.say('⚠️ الرابط غير صالح. يجب أن يكون رابط t.me يبدأ بـ https://', cancelKeyboard());
          return true;
        }
        await app.channels.update(data.id, { inviteUrl: text });
      }
      await app.adminState.clear(ctx.staff.telegramId);
      await ctx.say('✅ تم التحديث.');
      await showChannel(ctx, data.id);
      return true;
    }
    return false;
  },
};
