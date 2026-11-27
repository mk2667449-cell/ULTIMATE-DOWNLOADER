import type { App } from '../../app.ts';
import { SETTING_DEFS, SETTING_KEYS, isSettingKey } from '../../config/settings.ts';
import type { SettingKey } from '../../config/settings.ts';
import { APP_VERSION, GITHUB_REPO_URL } from '../../constants.ts';
import type { AdminStateRow } from '../../database/repositories/admin-state.repo.ts';
import { cancelKeyboard, pager } from '../../keyboards/admin.keyboard.ts';
import { cb, kb } from '../../keyboards/common.ts';
import { ROLE_LABEL } from '../../services/admin.service.ts';
import { ERROR_CODES } from '../../utils/errors.ts';
import type { ErrorCode } from '../../utils/errors.ts';
import { DEFAULT_ERROR_MESSAGES } from '../../i18n/ar.ts';
import type { Role } from '../../types/index.ts';
import { escapeHtml, truncate } from '../../utils/html.ts';
import { parseTelegramId } from '../../utils/validation.ts';
import type { TgMessage } from '../types.ts';
import { intArg, need } from './admin-core.ts';
import type { AdminCtx, AdminModule, Screen } from './admin-core.ts';

const ERR_PAGE = 8;
const ASSIGNABLE: Role[] = ['admin', 'moderator', 'support'];

function parseData<T>(raw: string | null): T | null {
  try {
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function settingsScreen(app: App): Promise<Screen> {
  const rows: ReturnType<typeof cb>[][] = [];
  for (const key of SETTING_KEYS) {
    const def = SETTING_DEFS[key];
    const value = await app.settings.get(key);
    if (def.type === 'bool') {
      rows.push([cb(`${value === '1' ? '🟢' : '⚪️'} ${def.label}`, `a:setb:${key}`)]);
    } else if (def.type === 'int') {
      rows.push([cb(`🔢 ${truncate(def.label, 30)}: ${value}`, `a:set:${key}`)]);
    } else {
      rows.push([cb(`✏️ ${def.label}`, `a:set:${key}`)]);
    }
  }
  return {
    text: '⚙️ <b>إعدادات البوت</b>\n\nكل الإعدادات تُحفظ في قاعدة البيانات وتُطبَّق فورًا دون إعادة نشر.',
    keyboard: kb(
      ...rows,
      [cb('🌐 تفعيل/تعطيل المنصات', 'a:pl'), cb('⚠️ رسائل الخطأ', 'a:er:0')],
      [cb('📣 إدارة رسائل البث', 'a:bcl'), cb('ℹ️ معلومات الإصدار', 'a:ver')],
      [cb('🔙 لوحة التحكم', 'a:home')],
    ),
  };
}

async function platformsScreen(app: App): Promise<Screen> {
  const rows: ReturnType<typeof cb>[][] = [];
  const all = app.engine.registry.all();
  for (let i = 0; i < all.length; i += 2) {
    const pair = await Promise.all(
      all.slice(i, i + 2).map(async (p) => cb(`${(await app.settings.isPlatformEnabled(p.id)) ? '✅' : '⏸'} ${p.displayName}`, `a:plt:${p.id}`)),
    );
    rows.push(pair);
  }
  return {
    text: '🌐 <b>المنصات</b>\n\nاضغط على منصة لتفعيلها أو إيقافها. المنصة الموقوفة ترفض الروابط برسالة واضحة.',
    keyboard: kb(...rows, [cb('🔙 الإعدادات', 'a:se')]),
  };
}

async function errorsScreen(app: App, page: number): Promise<Screen> {
  const p = Math.min(Math.max(0, page), Math.ceil(ERROR_CODES.length / ERR_PAGE) - 1);
  const slice = ERROR_CODES.slice(p * ERR_PAGE, p * ERR_PAGE + ERR_PAGE);
  const rows = await Promise.all(
    slice.map(async (c) => [cb(`${(await app.settings.getErrorOverride(c)) ? '✍️' : '▫️'} ${c}`, `a:ere:${c}`)]),
  );
  return {
    text: '⚠️ <b>رسائل الخطأ</b>\n\nاختر رمز خطأ لتعديل الرسالة التي تظهر للمستخدم. ✍️ = معدَّلة.',
    keyboard: kb(...rows, pager('a:er', p, ERROR_CODES.length, ERR_PAGE), [cb('🔙 الإعدادات', 'a:se')]),
  };
}

async function adminsScreen(app: App): Promise<Screen> {
  const admins = await app.admins.list();
  const lines = [`${ROLE_LABEL.owner}: <code>${app.env.OWNER_ID}</code>`, ...admins.map((a) => `${ROLE_LABEL[a.role === 'owner' ? 'admin' : a.role]}: <code>${a.telegram_id}</code>`)];
  return {
    text: `👮 <b>المسؤولون</b>\n\n${lines.join('\n')}\n\n<b>الصلاحيات:</b>\n🛡 مدير: كل شيء عدا إدارة المسؤولين\n🧰 مشرف: المستخدمون (حظر/ملاحظات) + السجل + الإحصائيات\n🎧 دعم: عرض المستخدمين والملاحظات + الإحصائيات`,
    keyboard: kb(
      ...admins.map((a) => [cb(`${ROLE_LABEL[a.role === 'owner' ? 'admin' : a.role]} · ${a.telegram_id}`, `a:adv:${a.telegram_id}`)]),
      [cb('➕ إضافة مسؤول', 'a:ada')],
      [cb('🔙 لوحة التحكم', 'a:home')],
    ),
  };
}

function roleChoice(targetId: number, current?: Role): Screen {
  return {
    text: `👮 اختر دور المستخدم <code>${targetId}</code>:`,
    keyboard: kb(
      ...ASSIGNABLE.map((r) => [cb(`${current === r ? '• ' : ''}${ROLE_LABEL[r]}`, `a:adr:${targetId}:${r}`)]),
      current ? [cb('🗑 إزالة من المسؤولين', `a:adx:${targetId}`)] : [],
      [cb('🔙 المسؤولون', 'a:ad')],
    ),
  };
}

async function promptSetting(ctx: AdminCtx, key: SettingKey): Promise<void> {
  const def = SETTING_DEFS[key];
  const current = await ctx.app.settings.get(key);
  const hint = def.type === 'int' ? `\nالمدى: ${'min' in def ? def.min : ''}–${'max' in def ? def.max : ''}` : def.type === 'text' && 'maxLen' in def ? `\nالحد الأقصى: ${def.maxLen} حرفًا` : '';
  const note = key === 'welcome_message' ? '\nيمكنك استخدام <code>{developer}</code> لإدراج اسم المطور. السطر الأول يظهر بخط عريض.' : key === 'support_url' ? '\nأرسل <code>-</code> لحذف الرابط.' : '';
  await ctx.app.adminState.set(ctx.staff.telegramId, 'set.edit', { key }, ctx.app.now());
  await ctx.say(`✏️ <b>${def.label}</b>\n\nالقيمة الحالية:\n<pre>${escapeHtml(current || '—')}</pre>${hint}${note}\n\nأرسل القيمة الجديدة:`, cancelKeyboard());
}

export const settingsModule: AdminModule = {
  async callback(ctx, parts) {
    const { app } = ctx;
    const [section, a1, a2] = parts;
    switch (section) {
      case 'se':
        need(ctx, 'settings.edit');
        await ctx.answer();
        await ctx.show(await settingsScreen(app));
        return true;
      case 'set': {
        need(ctx, 'settings.edit');
        if (!a1 || !isSettingKey(a1) || SETTING_DEFS[a1].type === 'bool') return false;
        await ctx.answer();
        await promptSetting(ctx, a1);
        return true;
      }
      case 'setb': {
        need(ctx, 'settings.edit');
        if (!a1 || !isSettingKey(a1) || SETTING_DEFS[a1].type !== 'bool') return false;
        const on = await app.settings.toggle(a1);
        await app.logger.info('admin.setting.changed', { key: a1, value: on, by: ctx.staff.telegramId });
        await ctx.answer(on ? 'تم التفعيل' : 'تم التعطيل');
        await ctx.show(await settingsScreen(app));
        return true;
      }
      case 'pl':
        need(ctx, 'settings.edit');
        await ctx.answer();
        await ctx.show(await platformsScreen(app));
        return true;
      case 'plt': {
        need(ctx, 'settings.edit');
        const provider = app.engine.registry.all().find((p) => p.id === a1);
        if (!provider) return false;
        const enabled = await app.settings.isPlatformEnabled(provider.id);
        await app.settings.setPlatformEnabled(provider.id, !enabled);
        await ctx.answer(enabled ? 'تم إيقاف المنصة' : 'تم تفعيل المنصة');
        await ctx.show(await platformsScreen(app));
        return true;
      }
      case 'er':
        need(ctx, 'settings.edit');
        await ctx.answer();
        await ctx.show(await errorsScreen(app, Number(a1) || 0));
        return true;
      case 'ere': {
        need(ctx, 'settings.edit');
        const code = ERROR_CODES.find((c) => c === a1);
        if (!code) return false;
        await ctx.answer();
        const current = (await app.settings.getErrorOverride(code)) ?? DEFAULT_ERROR_MESSAGES[code];
        await app.adminState.set(ctx.staff.telegramId, 'err.edit', { code }, app.now());
        await ctx.say(`⚠️ <b>${code}</b>\n\nالرسالة الحالية:\n<pre>${escapeHtml(current)}</pre>\nأرسل الرسالة الجديدة (حتى 400 حرف)، أو أرسل <code>-</code> للعودة إلى الافتراضية.`, cancelKeyboard());
        return true;
      }
      case 'ver': {
        need(ctx, 'settings.edit');
        await ctx.answer();
        const dev = await app.settings.get('developer_name');
        await ctx.show({
          text: `ℹ️ <b>معلومات الإصدار</b>\n\n🔖 الإصدار: ${escapeHtml(app.env.APP_VERSION ?? APP_VERSION)}\n👨‍💻 المطور: ${escapeHtml(dev)}\n🔌 خدمة التنزيل: ${app.engine.resolverConfigured ? 'مُهيأة' : 'غير مُهيأة'}\n📦 Queues: ${app.env.DOWNLOAD_QUEUE || app.env.BROADCAST_QUEUE ? 'مفعّلة' : 'غير مفعّلة (waitUntil + Cron)'}\n🌐 المنصات المسجلة: ${app.engine.registry.all().length}\n🗂 المستودع: ${GITHUB_REPO_URL}`,
          keyboard: kb([cb('🔙 الإعدادات', 'a:se')]),
        });
        return true;
      }
      case 'ad':
        need(ctx, 'admins.manage');
        await ctx.answer();
        await ctx.show(await adminsScreen(app));
        return true;
      case 'ada':
        need(ctx, 'admins.manage');
        await ctx.answer();
        await app.adminState.set(ctx.staff.telegramId, 'admin.add', undefined, app.now());
        await ctx.say('👮 أرسل <b>Telegram ID</b> الرقمي للمستخدم الذي تريد إضافته كمسؤول.', cancelKeyboard());
        return true;
      case 'adv': {
        need(ctx, 'admins.manage');
        const id = intArg(a1);
        const row = await app.admins.get(id);
        await ctx.answer();
        await ctx.show(roleChoice(id, row ? (row.role === 'owner' ? 'admin' : row.role) : undefined));
        return true;
      }
      case 'adr': {
        need(ctx, 'admins.manage');
        const id = intArg(a1);
        const role = ASSIGNABLE.find((r) => r === a2);
        if (!role) return false;
        await app.rbac.addAdmin(ctx.staff.telegramId, id, role);
        await app.logger.info('admin.role.set', { target: id, role, by: ctx.staff.telegramId });
        await ctx.answer('✅ تم الحفظ');
        await ctx.show(await adminsScreen(app));
        return true;
      }
      case 'adx': {
        need(ctx, 'admins.manage');
        const removed = await app.rbac.removeAdmin(ctx.staff.telegramId, intArg(a1));
        await app.logger.info('admin.role.removed', { target: intArg(a1), by: ctx.staff.telegramId });
        await ctx.answer(removed ? '🗑 تمت الإزالة' : 'غير موجود');
        await ctx.show(await adminsScreen(app));
        return true;
      }
      default:
        return false;
    }
  },

  async input(ctx, msg: TgMessage, state: AdminStateRow) {
    const { app } = ctx;
    const text = (msg.text ?? '').trim();

    if (state.state === 'set.edit') {
      need(ctx, 'settings.edit');
      const data = parseData<{ key: string }>(state.data);
      if (!data || !isSettingKey(data.key)) return false;
      const value = data.key === 'support_url' && text === '-' ? '' : text;
      const error = await app.settings.set(data.key, value);
      if (error) {
        await ctx.say(`⚠️ ${error}\nأعد المحاولة أو اضغط إلغاء.`, cancelKeyboard());
        return true;
      }
      await app.logger.info('admin.setting.changed', { key: data.key, by: ctx.staff.telegramId });
      await app.adminState.clear(ctx.staff.telegramId);
      await ctx.say('✅ تم حفظ الإعداد.');
      await ctx.show(await settingsScreen(app));
      return true;
    }

    if (state.state === 'err.edit') {
      need(ctx, 'settings.edit');
      const data = parseData<{ code: ErrorCode }>(state.data);
      if (!data) return false;
      if (text === '-') await app.settings.reset(`err.${data.code}`);
      else {
        const error = await app.settings.setErrorOverride(data.code, text);
        if (error) {
          await ctx.say(`⚠️ ${error}`, cancelKeyboard());
          return true;
        }
      }
      await app.adminState.clear(ctx.staff.telegramId);
      await ctx.say('✅ تم الحفظ.');
      await ctx.show(await errorsScreen(app, 0));
      return true;
    }

    if (state.state === 'admin.add') {
      need(ctx, 'admins.manage');
      const id = parseTelegramId(text);
      if (id === null || id <= 0) {
        await ctx.say('⚠️ أرسل معرّفًا رقميًا صحيحًا.', cancelKeyboard());
        return true;
      }
      if (app.rbac.isOwner(id)) {
        await ctx.say('ℹ️ هذا المستخدم هو المالك بالفعل.', cancelKeyboard());
        return true;
      }
      await app.adminState.clear(ctx.staff.telegramId);
      await ctx.show(roleChoice(id));
      return true;
    }
    return false;
  },
};
