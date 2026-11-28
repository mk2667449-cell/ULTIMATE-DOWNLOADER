import { APP_NAME } from '../constants.ts';
import type { ErrorCode } from '../utils/errors.ts';
import { escapeHtml, formatBytes, formatDuration, truncate } from '../utils/html.ts';
import type { ContentType, MediaFormat, MediaInfo } from '../types/index.ts';

export const DEFAULT_WELCOME = `أهلًا بك في ${APP_NAME}

منصتك الذكية لتنزيل الوسائط من منصات التواصل الاجتماعي.

أرسل رابط المحتوى الذي تريد تنزيله، وسنتولى تحليل الرابط وعرض خيارات التنزيل المتاحة لك.

سريع، بسيط، وسهل الاستخدام.

المطور: {developer}`;

export const DEFAULT_ERROR_MESSAGES: Record<ErrorCode, string> = {
  INVALID_URL: '❌ الرابط غير صالح. تأكد من نسخه كاملًا ثم أرسله مرة أخرى.',
  NO_URL: '📎 لم أجد رابطًا في رسالتك. أرسل رابط الفيديو أو المنشور مباشرة.',
  UNSAFE_URL: '🚫 هذا الرابط غير مسموح به لأسباب أمنية.',
  UNSUPPORTED_PLATFORM: '🌐 هذه المنصة غير مدعومة حاليًا. اضغط «المنصات المدعومة» لمعرفة المنصات المتاحة.',
  UNSUPPORTED_CONTENT: '⚠️ هذا النوع من الروابط غير مدعوم (مثل صفحات الحسابات أو القوائم). أرسل رابط منشور أو فيديو محدد.',
  PLATFORM_DISABLED: '⏸ تم إيقاف هذه المنصة مؤقتًا من قِبل الإدارة. حاول لاحقًا.',
  RESOLVER_NOT_CONFIGURED: '🛠 خدمة التنزيل غير مفعّلة حاليًا. تواصل مع الدعم الفني.',
  RESOLVER_FAILED: '⚠️ تعذّر تحليل هذا المحتوى حاليًا. حاول مرة أخرى بعد قليل.',
  RESOLVER_TIMEOUT: '⏱ استغرق التحليل وقتًا أطول من المعتاد. حاول مرة أخرى.',
  RESOLVER_BUSY: '🚦 الخدمة مشغولة الآن. حاول بعد دقيقة.',
  RESOLVER_AUTH: '🛠 خدمة التنزيل ترفض مفتاح الاتصال. تم إبلاغ الإدارة.',
  RESOLVER_MISCONFIGURED: '🛠 عنوان خدمة التنزيل غير صحيح. تم إبلاغ الإدارة.',
  CONTENT_UNAVAILABLE: '🔎 المحتوى غير متاح أو تم حذفه.',
  CONTENT_PRIVATE: '🔒 هذا المحتوى خاص أو يتطلب تسجيل دخول، ولا يمكن تنزيله.',
  NO_MEDIA: '📭 لم يتم العثور على وسائط قابلة للتنزيل في هذا الرابط.',
  FILE_TOO_LARGE: '📦 حجم الملف أكبر من الحد المسموح للإرسال عبر Telegram.',
  SEND_FAILED: '⚠️ تعذّر إرسال الملف. حاول مرة أخرى.',
  RATE_LIMITED: '⏳ وصلت إلى الحد الأقصى للطلبات. حاول بعد {minutes} دقيقة.',
  TOO_MANY_JOBS: '⏳ لديك طلبات قيد المعالجة الآن. انتظر حتى تنتهي ثم أعد المحاولة.',
  DUPLICATE: '♻️ هذا الرابط قيد المعالجة بالفعل أو بانتظار اختيارك. تحقق من الرسائل السابقة.',
  JOB_EXPIRED: '⌛ انتهت صلاحية هذا الطلب. أرسل الرابط مرة أخرى.',
  JOB_BUSY: '⏳ الملف قيد الإرسال الآن، انتظر قليلًا.',
  JOB_NOT_FOUND: '❓ لم يتم العثور على هذا الطلب.',
  FORBIDDEN: '🚫 ليست لديك صلاحية لهذا الإجراء.',
  BANNED: '🚫 تم حظرك من استخدام البوت.',
  MAINTENANCE: '🛠 البوت في وضع الصيانة حاليًا. سنعود قريبًا.',
  INTERRUPTED: '⚠️ توقفت المعالجة بشكل غير متوقع. أرسل الرابط مرة أخرى.',
  INTERNAL: '⚠️ حدث خطأ غير متوقع. تم تسجيله وسنعمل على إصلاحه.',
};

export function interpolate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** Renders the welcome template: first line in bold, everything else escaped. */
export function renderWelcome(template: string, vars: { developer: string }): string {
  const filled = interpolate(template, { developer: vars.developer, name: APP_NAME });
  const idx = filled.indexOf('\n');
  const first = idx === -1 ? filled : filled.slice(0, idx);
  const rest = idx === -1 ? '' : filled.slice(idx);
  return `<b>${escapeHtml(first)}</b>${escapeHtml(rest)}`;
}

export const ar = {
  sendLinkPrompt:
    '📥 <b>أرسل الآن رابط المحتوى</b>\n\nأرسل رابط فيديو أو منشور من إحدى المنصات المدعومة، وسأعرض لك خيارات التنزيل المتاحة.',
  analyzing: '⏳ <b>جاري تحليل الرابط…</b>\nلحظات ونعرض لك الخيارات المتاحة.',
  sending: '📤 <b>جاري تجهيز الملف وإرساله…</b>',
  subscriptionRequired: '🔒 <b>يجب الاشتراك في قنواتنا أولًا</b> لاستخدام خدمة التحميل.\n\nاشترك ثم اضغط «التحقق من الاشتراك».',
  subscriptionStillMissing: '⚠️ لم يتم التحقق من اشتراكك بعد. تأكد من الاشتراك في جميع القنوات ثم اضغط التحقق مرة أخرى.',
  subscriptionVerified: '✅ تم التحقق من اشتراكك بنجاح.',
  subscriptionVerifiedNoPending: '✅ تم التحقق من اشتراكك بنجاح. أرسل الآن رابط المحتوى الذي تريد تنزيله.',
  subscriptionStillMissingAlert: 'لم تشترك في جميع القنوات بعد.',
  resuming: '🔄 نتابع طلبك السابق…',
  retrying: '⏳ <b>خدمة التنزيل تستيقظ…</b>\nسنعيد المحاولة تلقائيًا، لا داعي لإرسال الرابط مجددًا.',
  jobCancelled: 'تم الإغلاق.',
  cardClosed: '✖️ تم إغلاق الطلب.',
  home: '🏠 القائمة الرئيسية',
  noStatsYet: 'لم تقم بأي عملية تحميل بعد.',
  platformsHeader: '🌐 <b>المنصات المدعومة</b>',
  platformsFooter:
    '\nℹ️ تتم معالجة الروابط عبر خدمة التنزيل المرتبطة بالبوت. المنصات المعروضة قابلة للتفعيل أو الإيقاف من الإدارة.',
  resolverMissing: '\n⚠️ <b>تنبيه:</b> خدمة التنزيل لم تُهيَّأ بعد، لذلك لا يمكن إكمال التنزيل حاليًا.',
  maintenanceNotice: '🛠 البوت في وضع الصيانة حاليًا. سنعود قريبًا.',
  genericPrompt: 'أرسل رابط الفيديو أو المنشور الذي تريد تنزيله 📎',
};

export function aboutText(version: string, developer: string): string {
  return `ℹ️ <b>${APP_NAME}</b>\n\nمنصة ذكية لتنزيل الوسائط المتاحة والمصرّح بتنزيلها من منصات التواصل الاجتماعي.\n\n🔖 الإصدار: ${escapeHtml(version)}\n👨‍💻 المطور: ${escapeHtml(developer)}\n\n🔐 لا نخزّن بيانات تسجيل الدخول ولا نتجاوز القيود التقنية للمنصات.`;
}

export function supportText(supportUrl: string): string {
  return supportUrl
    ? '💬 <b>الدعم الفني</b>\n\nاضغط الزر أدناه للتواصل مع فريق الدعم.'
    : '💬 <b>الدعم الفني</b>\n\nلم يُحدَّد رابط للدعم بعد. تواصل مع مالك البوت مباشرة.';
}

export function signature(developer: string): string {
  return `<b>${APP_NAME}</b>\nتمت المعالجة بنجاح.\n\nDeveloper: ${escapeHtml(developer)}`;
}

const CONTENT_LABEL: Record<ContentType, string> = {
  video: '🎬 فيديو',
  audio: '🎵 صوت',
  image: '🖼 صورة',
  album: '🖼 ألبوم صور',
  unknown: '📄 وسائط',
};

export function cardText(info: MediaInfo, platformName: string): string {
  const lines: string[] = [];
  if (info.title) lines.push(`📌 <b>${escapeHtml(truncate(info.title, 180))}</b>`);
  lines.push(`🌐 المنصة: ${escapeHtml(platformName)}`);
  if (info.author) lines.push(`👤 الناشر: ${escapeHtml(truncate(info.author, 60))}`);
  lines.push(`🗂 النوع: ${CONTENT_LABEL[info.contentType]}`);
  if (info.durationSec !== undefined) lines.push(`⏱ المدة: ${formatDuration(info.durationSec)}`);
  lines.push('\nاختر ما تريد تنزيله 👇');
  return lines.join('\n');
}

export function infoText(info: MediaInfo, platformName: string): string {
  const row = (f: MediaFormat): string => {
    const quality = f.quality ? escapeHtml(f.quality) : undefined; // provider-supplied text: always escaped
    const label = f.kind === 'video' ? `🎬 ${quality ?? (f.height ? `${f.height}p` : 'فيديو')}` : f.kind === 'audio' ? `🎵 ${quality ?? 'صوت'}` : '🖼 صورة';
    return `• ${label}${f.ext ? ` (${escapeHtml(f.ext)})` : ''} — ${formatBytes(f.sizeBytes)}`;
  };
  const shown = info.formats.slice(0, 15).map(row).join('\n');
  const more = info.formats.length > 15 ? `\n… و${info.formats.length - 15} خيارات أخرى` : '';
  return `ℹ️ <b>معلومات المحتوى</b>\n\n🌐 المنصة: ${escapeHtml(platformName)}\n🗂 النوع: ${CONTENT_LABEL[info.contentType]}\n${info.durationSec !== undefined ? `⏱ المدة: ${formatDuration(info.durationSec)}\n` : ''}\n<b>الوسائط المتاحة:</b>\n${shown}${more}`;
}
