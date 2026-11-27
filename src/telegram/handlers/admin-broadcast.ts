import type { AdminStateRow } from '../../database/repositories/admin-state.repo.ts';
import type { BroadcastRow } from '../../database/repositories/broadcasts.repo.ts';
import { cancelKeyboard } from '../../keyboards/admin.keyboard.ts';
import { cb, kb } from '../../keyboards/common.ts';
import { parseButtons } from '../../services/broadcast.service.ts';
import type { BroadcastContent, BroadcastType, NoticeKind } from '../../types/index.ts';
import { escapeHtml, formatDateTime } from '../../utils/html.ts';
import { TelegramApiError } from '../api.ts';
import type { TgMessage } from '../types.ts';
import { intArg, need } from './admin-core.ts';
import type { AdminCtx, AdminModule, Screen } from './admin-core.ts';

const TYPES: BroadcastType[] = ['text', 'photo', 'video', 'buttons', 'update', 'maintenance', 'important'];

const TYPE_LABEL: Record<BroadcastType, string> = {
  text: '📝 رسالة نصية',
  photo: '🖼 صورة مع وصف',
  video: '🎬 فيديو مع وصف',
  buttons: '🔘 رسالة مع أزرار',
  update: '🆕 إعلان تحديث',
  maintenance: '🛠 إشعار صيانة',
  important: '❗ إشعار مهم',
};

const PROMPT: Record<BroadcastType, string> = {
  text: 'أرسل الآن <b>نص الرسالة</b> (يُحفظ التنسيق كما هو).',
  photo: 'أرسل الآن <b>الصورة</b> مع الوصف (Caption).',
  video: 'أرسل الآن <b>الفيديو</b> مع الوصف (Caption).',
  buttons: 'أرسل الآن <b>الرسالة</b> (نص أو صورة أو فيديو). بعدها سأطلب منك الأزرار.',
  update: 'أرسل نص <b>إعلان التحديث</b>.',
  maintenance: 'أرسل نص <b>إشعار الصيانة</b>.',
  important: 'أرسل نص <b>الإشعار المهم</b>.',
};

const STATUS_LABEL: Record<BroadcastRow['status'], string> = {
  RUNNING: '🔄 جارٍ',
  COMPLETED: '✅ مكتمل',
  CANCELLED: '⏹ ملغى',
  FAILED: '❌ فشل',
};

function parseData<T>(raw: string | null): T | null {
  try {
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function menuScreen(): Screen {
  const rows = TYPES.map((t) => [cb(TYPE_LABEL[t], `a:bcn:${t}`)]);
  return {
    text: '📣 <b>البث الجماعي</b>\n\nاختر نوع الرسالة. ستظهر لك معاينة وتأكيد قبل الإرسال.',
    keyboard: kb(...rows, [cb('📋 سجل البث', 'a:bcl')], [cb('🔙 لوحة التحكم', 'a:home')]),
  };
}

async function previewAndConfirm(ctx: AdminCtx, type: BroadcastType, content: BroadcastContent): Promise<void> {
  const { app } = ctx;
  try {
    await app.broadcast.sendTo(ctx.chatId, content);
  } catch (e) {
    const why = e instanceof TelegramApiError ? e.description : 'خطأ غير معروف';
    await ctx.say(`❌ تعذّرت المعاينة: ${escapeHtml(why)}`, cancelKeyboard());
    return;
  }
  const target = await app.db.first<{ c: number }>('SELECT COUNT(*) AS c FROM users WHERE is_banned = 0 AND bot_blocked = 0');
  await app.adminState.set(ctx.staff.telegramId, 'bc.confirm', { type, content }, app.now());
  await ctx.say(
    `👆 <b>هذه معاينة الرسالة</b> (${TYPE_LABEL[type]})\n\n🎯 سيتم الإرسال إلى <b>${target?.c ?? 0}</b> مستخدم.\nهل تريد التأكيد؟`,
    kb([cb('✅ تأكيد الإرسال', 'a:bcc'), cb('❌ إلغاء', 'a:bcx')]),
  );
}

async function detailScreen(ctx: AdminCtx, id: number): Promise<Screen> {
  const { app } = ctx;
  const b = await app.broadcasts.get(id);
  if (!b) return { text: '❓ عملية البث غير موجودة.', keyboard: kb([cb('🔙 سجل البث', 'a:bcl')]) };
  const c = await app.broadcasts.counts(id);
  const done = c.sent + c.failed + c.blocked;
  const rate = b.total_targets === 0 ? 0 : Math.round((c.sent / b.total_targets) * 1000) / 10;
  return {
    text: `📣 <b>بث #${b.id}</b> — ${STATUS_LABEL[b.status]}\n\nالنوع: ${escapeHtml(b.message_type)}\n🕒 البدء: ${formatDateTime(b.created_at)}\n${b.completed_at ? `🏁 الانتهاء: ${formatDateTime(b.completed_at)}\n` : ''}\n🎯 المستهدفون: ${b.total_targets}\n📤 المعالَجون: ${done}\n✅ تم الإرسال: ${c.sent}\n❌ فشل: ${c.failed}\n🚫 غير متاحين: ${c.blocked}\n⏳ بالانتظار: ${c.pending + c.sending}\n📈 نسبة النجاح: ${rate}%`,
    keyboard: kb(
      [cb('🔄 تحديث', `a:bcv:${b.id}`), b.status === 'RUNNING' ? cb('⏹ إلغاء البث', `a:bck:${b.id}`) : undefined],
      [cb('🔙 سجل البث', 'a:bcl')],
    ),
  };
}

export const broadcastModule: AdminModule = {
  async callback(ctx, parts) {
    const { app } = ctx;
    const [section, a1] = parts;
    switch (section) {
      case 'bc':
        need(ctx, 'broadcast.send');
        await ctx.answer();
        await ctx.show(menuScreen());
        return true;
      case 'bcn': {
        need(ctx, 'broadcast.send');
        const type = TYPES.find((t) => t === a1);
        if (!type) return false;
        await ctx.answer();
        await app.adminState.set(ctx.staff.telegramId, 'bc.compose', { type }, app.now());
        await ctx.say(`${TYPE_LABEL[type]}\n\n${PROMPT[type]}`, cancelKeyboard());
        return true;
      }
      case 'bcx':
        need(ctx, 'broadcast.send');
        await app.adminState.clear(ctx.staff.telegramId);
        await ctx.answer('تم الإلغاء');
        await ctx.show(menuScreen());
        return true;
      case 'bcc': {
        need(ctx, 'broadcast.send');
        const state = await app.adminState.get(ctx.staff.telegramId);
        const data = state?.state === 'bc.confirm' ? parseData<{ type: BroadcastType; content: BroadcastContent }>(state.data) : null;
        if (!data) {
          await ctx.answer('لا توجد رسالة بانتظار التأكيد.', true);
          return true;
        }
        await app.adminState.clear(ctx.staff.telegramId); // prevents double-confirmation
        await ctx.answer('🚀 بدأ البث');
        const res = await app.broadcast.start(ctx.staff.telegramId, data.type, data.content);
        await ctx.show({
          text: `🚀 <b>بدأ البث #${res.id}</b>\n\n🎯 المستهدفون: ${res.total}\nيعمل في الخلفية دون التأثير على استقبال الروابط. ستصلك رسالة بالتقرير النهائي عند الانتهاء.`,
          keyboard: kb([cb('📋 متابعة التقدم', `a:bcv:${res.id}`)], [cb('🔙 لوحة التحكم', 'a:home')]),
        });
        return true;
      }
      case 'bcl': {
        need(ctx, 'broadcast.send');
        await ctx.answer();
        const list = await app.broadcasts.list(8);
        await ctx.show({
          text: `📋 <b>سجل البث</b>\n\n${list.length ? '' : 'لا توجد عمليات بث بعد.'}`,
          keyboard: kb(
            ...list.map((b) => [cb(`#${b.id} ${STATUS_LABEL[b.status]} · ${b.success_count}/${b.total_targets}`, `a:bcv:${b.id}`)]),
            [cb('🔙 البث الجماعي', 'a:bc')],
          ),
        });
        return true;
      }
      case 'bcv':
        need(ctx, 'broadcast.send');
        await ctx.answer();
        await ctx.show(await detailScreen(ctx, intArg(a1)));
        return true;
      case 'bck': {
        need(ctx, 'broadcast.send');
        const id = intArg(a1);
        const ok = await app.broadcast.cancel(id);
        await ctx.answer(ok ? '⏹ تم إلغاء البث' : 'لا يمكن إلغاء هذا البث', !ok);
        await ctx.show(await detailScreen(ctx, id));
        return true;
      }
      default:
        return false;
    }
  },

  async input(ctx, msg: TgMessage, state: AdminStateRow) {
    if (state.state !== 'bc.compose' && state.state !== 'bc.buttons') return false;
    need(ctx, 'broadcast.send');
    const { app } = ctx;
    const text = (msg.text ?? '').trim();

    if (state.state === 'bc.compose') {
      const data = parseData<{ type: BroadcastType }>(state.data);
      if (!data) return false;
      const type = data.type;
      const copy: BroadcastContent = { kind: 'copy', fromChatId: msg.chat.id, messageId: msg.message_id };

      if (type === 'text') {
        if (!text) {
          await ctx.say('⚠️ أرسل رسالة نصية.', cancelKeyboard());
          return true;
        }
        await previewAndConfirm(ctx, type, copy);
      } else if (type === 'photo') {
        if (!msg.photo?.length) {
          await ctx.say('⚠️ أرسل صورة.', cancelKeyboard());
          return true;
        }
        await previewAndConfirm(ctx, type, copy);
      } else if (type === 'video') {
        if (!msg.video && !msg.animation) {
          await ctx.say('⚠️ أرسل فيديو.', cancelKeyboard());
          return true;
        }
        await previewAndConfirm(ctx, type, copy);
      } else if (type === 'buttons') {
        if (!text && !msg.photo?.length && !msg.video) {
          await ctx.say('⚠️ أرسل نصًا أو صورة أو فيديو.', cancelKeyboard());
          return true;
        }
        await app.adminState.set(ctx.staff.telegramId, 'bc.buttons', { type, fromChatId: msg.chat.id, messageId: msg.message_id }, app.now());
        await ctx.say('🔘 أرسل الأزرار، كل زر في سطر بالصيغة:\n<code>نص الزر | https://example.com</code>\n(حتى 6 أزرار)', cancelKeyboard());
      } else {
        const notice: NoticeKind = type;
        if (!text || [...text].length > 3500) {
          await ctx.say('⚠️ أرسل نصًا لا يتجاوز 3500 حرف.', cancelKeyboard());
          return true;
        }
        await previewAndConfirm(ctx, type, { kind: 'notice', notice, text });
      }
      return true;
    }

    // bc.buttons
    const data = parseData<{ type: BroadcastType; fromChatId: number; messageId: number }>(state.data);
    if (!data) return false;
    const parsed = parseButtons(text);
    if (parsed.error) {
      await ctx.say(`⚠️ ${escapeHtml(parsed.error)}`, cancelKeyboard());
      return true;
    }
    await previewAndConfirm(ctx, 'buttons', { kind: 'copy', fromChatId: data.fromChatId, messageId: data.messageId, buttons: parsed.buttons });
    return true;
  },
};
