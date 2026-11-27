import type { InlineButton, InlineKeyboard } from '../telegram/types.ts';
import type { Permission } from '../types/index.ts';
import { cb, kb } from './common.ts';

export function backHome(): InlineKeyboard {
  return kb([cb('🔙 لوحة التحكم', 'a:home')]);
}

export function cancelKeyboard(): InlineKeyboard {
  return kb([cb('✖️ إلغاء', 'a:cancel')]);
}

export function adminHome(has: (p: Permission) => boolean): InlineKeyboard {
  const rows: (InlineButton | undefined)[][] = [
    [has('users.view') ? cb('👥 المستخدمون', 'a:us:0') : undefined, has('channels.manage') ? cb('📢 الاشتراك الإجباري', 'a:ch') : undefined],
    [has('logs.view') ? cb('📜 سجل العمليات', 'a:lg:a:-:7:0') : undefined, has('stats.view') ? cb('📊 الإحصائيات', 'a:st:d') : undefined],
    [has('broadcast.send') ? cb('📣 البث الجماعي', 'a:bc') : undefined, has('settings.edit') ? cb('⚙️ الإعدادات', 'a:se') : undefined],
    [has('system.view') ? cb('🩺 حالة النظام', 'a:sy') : undefined, has('admins.manage') ? cb('👮 المسؤولون', 'a:ad') : undefined],
    [cb('🔄 تحديث', 'a:home'), cb('🏠 القائمة الرئيسية', 'u:home')],
  ];
  return kb(...rows);
}

/** ◀️ / ▶️ navigation row. Buttons are only added when the corresponding page exists. */
export function pager(prefix: string, page: number, total: number, pageSize: number): InlineButton[] {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const row: InlineButton[] = [];
  if (page > 0) row.push(cb('◀️ السابق', `${prefix}:${page - 1}`));
  if (page + 1 < pages) row.push(cb('التالي ▶️', `${prefix}:${page + 1}`));
  return row;
}
