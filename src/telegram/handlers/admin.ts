import type { App } from '../../app.ts';
import { APP_NAME } from '../../constants.ts';
import { adminHome, backHome } from '../../keyboards/admin.keyboard.ts';
import { cb, kb } from '../../keyboards/common.ts';
import type { Staff } from '../../middleware/authorization.ts';
import type { AdminStateRow } from '../../database/repositories/admin-state.repo.ts';
import { AppError, toAppError } from '../../utils/errors.ts';
import { need } from './admin-core.ts';
import type { AdminCtx, AdminModule, Screen } from './admin-core.ts';
import { escapeHtml, formatDateTime } from '../../utils/html.ts';
import type { TgMessage } from '../types.ts';
import type { CallbackCtx } from './context.ts';
import { broadcastModule } from './admin-broadcast.ts';
import { channelsModule } from './admin-channels.ts';
import { reportsModule } from './admin-reports.ts';
import { settingsModule } from './admin-settings.ts';
import { usersModule } from './admin-users.ts';

const MODULES: readonly AdminModule[] = [usersModule, channelsModule, reportsModule, broadcastModule, settingsModule];

/* ───────────────────────── home / system ───────────────────────── */

export async function homeScreen(app: App, staff: Staff): Promise<Screen> {
  const keyboard = adminHome((p) => staff.permissions.has(p));
  const header = `🛠 <b>لوحة التحكم — ${APP_NAME}</b>\n`;
  if (!staff.permissions.has('stats.view')) return { text: `${header}\nاختر قسمًا من الأزرار أدناه.`, keyboard };
  const [o, ping, lastUpdate, maintenance] = await Promise.all([
    app.stats.overview(),
    app.health.ping(),
    app.updates.lastReceivedAt(),
    app.settings.getBool('maintenance_mode'),
  ]);
  const platforms = o.topPlatforms.length ? o.topPlatforms.map((p) => `${escapeHtml(p.platform)} (${p.c})`).join('، ') : '—';
  const text = `${header}
👥 إجمالي المستخدمين: <b>${o.totalUsers}</b>
🟢 النشطون (24 ساعة): <b>${o.active24h}</b>
🆕 مستخدمون جدد اليوم: <b>${o.newToday}</b>
🚫 المحظورون: <b>${o.banned}</b>

📥 عمليات التحميل: <b>${o.totalDownloads}</b>
✅ الناجحة: <b>${o.ok}</b>   ❌ الفاشلة: <b>${o.failed}</b>
⚙️ قيد التنفيذ الآن: <b>${o.concurrent}</b>
🏆 أكثر المنصات: ${platforms}

🖥 حالة النظام: ${maintenance ? '🛠 وضع الصيانة' : '🟢 يعمل'}
🗄 قاعدة البيانات: ${ping.ok ? `🟢 متصلة (${ping.latencyMs} ms)` : '🔴 غير متاحة'}
📨 آخر تحديث من Telegram: ${formatDateTime(lastUpdate)}`;
  return { text, keyboard };
}

export async function showAdminHomeForMessage(app: App, staff: Staff, chatId: number): Promise<void> {
  const s = await homeScreen(app, staff);
  await app.tg.sendMessage(chatId, s.text, { parseMode: 'HTML', replyMarkup: s.keyboard });
}

async function systemScreen(ctx: AdminCtx): Promise<Screen> {
  const h = await ctx.app.health.report();
  const wh = h.webhook
    ? `${h.webhook.url ? '🟢 مضبوط' : '🔴 غير مضبوط'} — معلّق: ${h.webhook.pending_update_count}${h.webhook.last_error_message ? `\n   ⚠️ آخر خطأ: ${escapeHtml(h.webhook.last_error_message.slice(0, 100))}` : ''}`
    : `🔴 تعذّر الفحص${h.webhookError ? ` (${escapeHtml(h.webhookError)})` : ''}`;
  const errors = h.recentErrors.length
    ? h.recentErrors.map((e) => `• [${e.level}] ${escapeHtml(e.event)} — ${formatDateTime(e.created_at)}`).join('\n')
    : 'لا توجد أخطاء مسجلة.';
  const text = `🩺 <b>حالة النظام</b>

🗄 D1: ${h.dbOk ? `🟢 يعمل (${h.dbLatencyMs} ms)` : '🔴 لا يستجيب'}
🔗 Webhook: ${wh}
📨 آخر تحديث: ${formatDateTime(h.lastUpdateAt)}
📦 Queues: التحميل ${h.queues.download ? '🟢' : '⚪️ غير مفعّلة'} | البث ${h.queues.broadcast ? '🟢' : '⚪️ غير مفعّلة'}
🔌 خدمة التنزيل الخارجية: ${h.resolverConfigured ? '🟢 مُهيأة' : '🟠 غير مُهيأة'}

⏳ مهام قيد التنفيذ: ${h.jobs.running}
🃏 بطاقات بانتظار الاختيار: ${h.jobs.ready}
📣 عمليات بث جارية: ${h.runningBroadcasts}

<b>آخر الأخطاء/التحذيرات:</b>
${errors}`;
  return { text, keyboard: kb([cb('🔌 اختبار خدمة التنزيل', 'a:sr')], [cb('🔄 تحديث', 'a:sy'), cb('🔙 لوحة التحكم', 'a:home')]) };
}

/* ───────────────────────── dispatch ───────────────────────── */

export function adminCtxFromCallback(c: CallbackCtx, staff: Staff): AdminCtx {
  return {
    app: c.app,
    staff,
    chatId: c.chatId,
    show: (s) => c.show(s.text, s.keyboard),
    say: async (text, keyboard) => {
      await c.app.tg.sendMessage(c.chatId, text, { parseMode: 'HTML', ...(keyboard ? { replyMarkup: keyboard } : {}), disablePreview: true });
    },
    answer: (text, alert) => c.answer(text, alert),
  };
}

export async function handleAdminCallback(c: CallbackCtx, parts: string[]): Promise<boolean> {
  const staff = c.staff;
  if (!staff) throw new AppError('FORBIDDEN', 'not staff'); // re-verified on every admin action
  const ctx = adminCtxFromCallback(c, staff);
  const section = parts[0];

  if (section === 'home') {
    await ctx.answer();
    await c.app.adminState.clear(c.fromId);
    await ctx.show(await homeScreen(c.app, staff));
    return true;
  }
  if (section === 'cancel') {
    await ctx.answer('تم الإلغاء');
    await c.app.adminState.clear(c.fromId);
    await ctx.show(await homeScreen(c.app, staff));
    return true;
  }
  if (section === 'sr') {
    need(ctx, 'system.view');
    await ctx.answer('جاري الاختبار…');
    const d = await c.app.engine.diagnoseResolver();
    const lines = !d
      ? ['⚪️ لا توجد معلومات.']
      : [
          `🌐 المضيف: <code>${escapeHtml(d.host ?? '—')}</code>`,
          `⚙️ مُهيأة: ${d.configured ? 'نعم' : 'لا'}`,
          `📡 GET /health: ${d.healthStatus === null ? '🔴 لا استجابة' : d.healthStatus === 200 ? '🟢 200' : `🟠 ${d.healthStatus}`}${d.healthMs !== null ? ` (${d.healthMs} ms)` : ''}`,
          `🔐 GET /auth-check: ${d.authStatus === null ? '🔴 لا استجابة' : d.authStatus === 200 ? '🟢 المفتاح صحيح' : `🔴 ${d.authStatus}`}${d.authMs !== null ? ` (${d.authMs} ms)` : ''}`,
          d.error ? `❗ ${escapeHtml(d.error)}` : '',
          d.authError ? `❗ ${escapeHtml(d.authError)}` : '',
          'ℹ️ فحص المصادقة يتحقق من المفتاح دون بدء تنزيل فيديو.',
          d.healthStatus === 404 ? '👉 404 = اسم الخدمة في PROVIDER_API_URL غير صحيح (أو المسار /health غير موجود).' : '',
          d.healthStatus !== null && d.healthStatus >= 502 ? '👉 الخدمة نائمة أو متعطلة (قد تنام خدمة Render المجانية بعد الخمول).' : '',
          d.healthMs !== null && d.healthMs > 8000 ? '👉 الاستجابة بطيئة؛ قد تكون الخدمة قد استيقظت للتو.' : '',
        ].filter(Boolean);
    await ctx.show({ text: `🔌 <b>اختبار خدمة التنزيل</b>\n\n${lines.join('\n')}`, keyboard: kb([cb('🔁 إعادة الاختبار', 'a:sr')], [cb('🔙 حالة النظام', 'a:sy')]) });
    return true;
  }
  if (section === 'sy') {
    need(ctx, 'system.view');
    await ctx.answer();
    await ctx.show(await systemScreen(ctx));
    return true;
  }
  for (const m of MODULES) {
    if (await m.callback(ctx, parts)) return true;
  }
  return false;
}

/** Handles a message from staff while a multi-step action is pending (e.g. "send the channel id"). */
export async function handleAdminInput(app: App, staff: Staff, msg: TgMessage, state: AdminStateRow): Promise<void> {
  const chatId = msg.chat.id;
  const ctx: AdminCtx = {
    app,
    staff,
    chatId,
    show: async (s) => {
      await app.tg.sendMessage(chatId, s.text, { parseMode: 'HTML', replyMarkup: s.keyboard, disablePreview: true });
    },
    say: async (text, keyboard) => {
      await app.tg.sendMessage(chatId, text, { parseMode: 'HTML', ...(keyboard ? { replyMarkup: keyboard } : {}), disablePreview: true });
    },
    answer: async () => undefined,
  };
  try {
    for (const m of MODULES) {
      if (m.input && (await m.input(ctx, msg, state))) return;
    }
    await app.adminState.clear(staff.telegramId);
    await ctx.say('⚠️ تعذّر فهم الإدخال. أُلغيت العملية.', backHome());
  } catch (e) {
    const err = toAppError(e);
    if (err.code === 'INTERNAL') await app.logger.error('admin.input.failed', { state: state.state, message: err.message });
    await ctx.say(await app.errorText(err), backHome());
  }
}
