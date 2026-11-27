import type { AdminStateRow } from '../../database/repositories/admin-state.repo.ts';
import type { UserRow } from '../../database/repositories/users.repo.ts';
import { backHome, cancelKeyboard, pager } from '../../keyboards/admin.keyboard.ts';
import { cb, kb } from '../../keyboards/common.ts';
import { ROLE_LABEL } from '../../services/admin.service.ts';
import { escapeHtml, formatDateTime, truncate } from '../../utils/html.ts';
import type { TgMessage } from '../types.ts';
import type { App } from '../../app.ts';
import { need, intArg } from './admin-core.ts';
import type { AdminCtx, AdminModule, Screen } from './admin-core.ts';
import { renderUserLogs } from './admin-reports.ts';

const PAGE_SIZE = 8;

export function userLabel(u: { username: string | null; first_name: string | null; telegram_id: number }): string {
  const name = u.username ? `@${u.username}` : (u.first_name ?? '—');
  return `${truncate(name, 24)} · ${u.telegram_id}`;
}

async function listScreen(app: App, page: number): Promise<Screen> {
  const total = await app.users.count();
  const maxPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const p = Math.min(Math.max(0, page), maxPage);
  const users = await app.users.list(PAGE_SIZE, p * PAGE_SIZE);
  const rows = users.map((u) => [cb(`${u.is_banned ? '🚫' : '👤'} ${userLabel(u)}`, `a:u:${u.id}`)]);
  const nav = pager('a:us', p, total, PAGE_SIZE);
  return {
    text: `👥 <b>المستخدمون</b>\n\nالإجمالي: ${total} — الصفحة ${p + 1}/${maxPage + 1}\nاختر مستخدمًا لعرض تفاصيله، أو ابحث بالمعرّف.`,
    keyboard: kb(...rows, nav, [cb('🔎 بحث بـ Telegram ID', 'a:usq')], [cb('🔙 لوحة التحكم', 'a:home')]),
  };
}

export async function userDetailScreen(ctx: AdminCtx, user: UserRow): Promise<Screen> {
  const { app, staff } = ctx;
  const s = await app.stats.userStats(user.id);
  const notes = await app.users.notes(user.id, 3);
  const role = await app.rbac.roleOf(user.telegram_id);
  const noteLines = notes.length ? notes.map((n) => `• ${escapeHtml(truncate(n.note, 120))} (${formatDateTime(n.created_at)})`).join('\n') : 'لا توجد ملاحظات.';
  const text = `👤 <b>تفاصيل المستخدم</b>

🆔 Telegram ID: <code>${user.telegram_id}</code>
📛 الاسم: ${escapeHtml(user.first_name ?? '—')}
🔖 اسم المستخدم: ${user.username ? `@${escapeHtml(user.username)}` : '—'}
${role ? `🎖 الدور: ${ROLE_LABEL[role]}\n` : ''}📅 التسجيل: ${formatDateTime(user.created_at)}
🕒 آخر نشاط: ${formatDateTime(user.last_active_at)}
🚦 الحالة: ${user.is_banned ? `🚫 محظور${user.ban_reason ? ` (${escapeHtml(user.ban_reason)})` : ''}` : '✅ نشط'}${user.bot_blocked ? '\n⛔️ أوقف البوت من طرفه' : ''}

📥 عدد التحميلات: ${s.total} (✅ ${s.ok} / ❌ ${s.failed})
🏆 المنصة الأكثر استخدامًا: ${escapeHtml(s.topPlatform ?? '—')}

📝 <b>ملاحظات إدارية:</b>
${noteLines}`;
  const has = (p: Parameters<typeof need>[1]): boolean => staff.permissions.has(p);
  return {
    text,
    keyboard: kb(
      [
        has('users.ban')
          ? user.is_banned
            ? cb('✅ فك الحظر', `a:uu:${user.id}`)
            : cb('🚫 حظر', `a:ub:${user.id}`)
          : undefined,
        has('users.note') ? cb('📝 إضافة ملاحظة', `a:un:${user.id}`) : undefined,
      ],
      [has('logs.view') ? cb('📜 سجل الاستخدام', `a:ul:${user.id}:0`) : undefined],
      [cb('🔙 المستخدمون', 'a:us:0'), cb('🏠 لوحة التحكم', 'a:home')],
    ),
  };
}

function parseData<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const usersModule: AdminModule = {
  async callback(ctx, parts) {
    const { app } = ctx;
    const [section, a1, a2] = parts;
    switch (section) {
      case 'us':
        need(ctx, 'users.view');
        await ctx.answer();
        await ctx.show(await listScreen(app, Number(a1) || 0));
        return true;
      case 'usq':
        need(ctx, 'users.view');
        await ctx.answer();
        await app.adminState.set(ctx.staff.telegramId, 'users.search', undefined, app.now());
        await ctx.say('🔎 أرسل <b>Telegram ID</b> أو <b>@username</b> للمستخدم.', cancelKeyboard());
        return true;
      case 'u': {
        need(ctx, 'users.view');
        const user = await app.users.getById(intArg(a1));
        await ctx.answer();
        if (!user) {
          await ctx.show({ text: '❓ المستخدم غير موجود.', keyboard: backHome() });
          return true;
        }
        await ctx.show(await userDetailScreen(ctx, user));
        return true;
      }
      case 'ub':
      case 'uu': {
        need(ctx, 'users.ban');
        const id = intArg(a1);
        const result = await app.accounts.setBanned(id, section === 'ub', section === 'ub' ? `by:${ctx.staff.telegramId}` : null);
        if (result === 'protected') {
          await ctx.answer('لا يمكن حظر مالك أو مسؤول.', true);
          return true;
        }
        if (result === 'not_found') {
          await ctx.answer('المستخدم غير موجود.', true);
          return true;
        }
        await app.logger.info(section === 'ub' ? 'admin.user.banned' : 'admin.user.unbanned', { userId: id, by: ctx.staff.telegramId });
        await ctx.answer(section === 'ub' ? '🚫 تم الحظر' : '✅ تم فك الحظر');
        const user = await app.users.getById(id);
        if (user) await ctx.show(await userDetailScreen(ctx, user));
        return true;
      }
      case 'un': {
        need(ctx, 'users.note');
        const user = await app.users.getById(intArg(a1));
        await ctx.answer();
        if (!user) return true;
        await app.adminState.set(ctx.staff.telegramId, 'user.note', { userId: user.id }, app.now());
        await ctx.say(`📝 أرسل نص الملاحظة للمستخدم <code>${user.telegram_id}</code> (حتى 500 حرف).`, cancelKeyboard());
        return true;
      }
      case 'ul': {
        need(ctx, 'logs.view');
        await ctx.answer();
        await ctx.show(await renderUserLogs(ctx, intArg(a1), Number(a2) || 0));
        return true;
      }
      default:
        return false;
    }
  },

  async input(ctx, msg: TgMessage, state: AdminStateRow) {
    const { app } = ctx;
    const text = (msg.text ?? '').trim();
    if (state.state === 'users.search') {
      need(ctx, 'users.view');
      const user = text ? await app.users.search(text) : null;
      if (!user) {
        await ctx.say('❓ لم يتم العثور على مستخدم بهذا المعرّف. جرّب مرة أخرى أو اضغط إلغاء.', cancelKeyboard());
        return true;
      }
      await app.adminState.clear(ctx.staff.telegramId);
      await ctx.show(await userDetailScreen(ctx, user));
      return true;
    }
    if (state.state === 'user.note') {
      need(ctx, 'users.note');
      const data = parseData<{ userId: number }>(state.data);
      if (!data || !text) {
        await ctx.say('أرسل نصًا للملاحظة.', cancelKeyboard());
        return true;
      }
      if ([...text].length > 500) {
        await ctx.say('الحد الأقصى 500 حرف. اختصر الملاحظة وأعد الإرسال.', cancelKeyboard());
        return true;
      }
      await app.users.addNote(data.userId, ctx.staff.telegramId, text, app.now());
      await app.adminState.clear(ctx.staff.telegramId);
      const user = await app.users.getById(data.userId);
      await ctx.say('✅ تمت إضافة الملاحظة.');
      if (user) await ctx.show(await userDetailScreen(ctx, user));
      return true;
    }
    return false;
  },
};

