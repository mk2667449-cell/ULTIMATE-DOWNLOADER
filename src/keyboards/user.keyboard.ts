import { ar } from '../i18n/ar.ts';
import type { ChannelRow } from '../database/repositories/channels.repo.ts';
import type { InlineKeyboard } from '../telegram/types.ts';
import type { MediaInfo } from '../types/index.ts';
import { formatBytes } from '../utils/html.ts';
import { cb, kb, urlButton } from './common.ts';

export function mainMenu(opts: { isAdmin: boolean; supportUrl: string }): InlineKeyboard {
  return kb(
    [cb('📥 تحميل محتوى', 'u:dl'), cb('🌐 المنصات المدعومة', 'u:pl')],
    [cb('📊 إحصائياتي', 'u:st'), cb('ℹ️ حول البوت', 'u:ab')],
    [opts.supportUrl ? urlButton('💬 الدعم الفني', opts.supportUrl) : cb('💬 الدعم الفني', 'u:sp')],
    opts.isAdmin ? [cb('🛠 لوحة الإدارة', 'a:home')] : [],
  );
}

export function backToMenu(): InlineKeyboard {
  return kb([cb(ar.home, 'u:home')]);
}

export function supportMenu(supportUrl: string): InlineKeyboard {
  return kb([supportUrl ? urlButton('💬 تواصل مع الدعم', supportUrl) : undefined], [cb(ar.home, 'u:home')]);
}

export function subscriptionKeyboard(missing: ChannelRow[]): InlineKeyboard {
  return kb(
    ...missing.map((c) => [urlButton(`📢 الاشتراك في ${c.title}`, c.invite_url)]),
    [cb('🔄 التحقق من الاشتراك', 's:check')],
  );
}

/** Quality heights offered as extra buttons (never includes qualities that do not exist). */
export function extraHeights(info: MediaInfo): number[] {
  const heights = [...new Set(info.formats.filter((f) => f.kind === 'video' && f.height).map((f) => f.height as number))].sort((a, b) => b - a);
  return heights.slice(1, 5);
}

export function downloadCard(downloadId: number, info: MediaInfo): InlineKeyboard {
  const videos = info.formats.filter((f) => f.kind === 'video');
  const hasAudio = info.formats.some((f) => f.kind === 'audio');
  const images = info.formats.filter((f) => f.kind === 'image');
  const rows: ReturnType<typeof cb>[][] = [];

  if (videos.length > 0) {
    rows.push([cb('🎬 تحميل الفيديو بجودة عالية', `d:${downloadId}:v`)]);
    const extra = extraHeights(info).map((h) => {
      const best = videos.filter((f) => f.height === h).sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))[0];
      const size = best?.sizeBytes ? ` · ${formatBytes(best.sizeBytes)}` : '';
      return cb(`${h}p${size}`, `d:${downloadId}:q:${h}`);
    });
    for (let i = 0; i < extra.length; i += 2) rows.push(extra.slice(i, i + 2));
  }
  if (hasAudio) {
    const audio = info.formats.find((f) => f.kind === 'audio');
    const size = audio?.sizeBytes ? ` (${formatBytes(audio.sizeBytes)})` : '';
    rows.push([cb(`🎵 تحميل كمقطع صوتي${size}`, `d:${downloadId}:a`)]);
  }
  if (images.length > 0) rows.push([cb(`🖼 تنزيل الصور (${images.length})`, `d:${downloadId}:i`)]);
  rows.push([cb('ℹ️ معلومات المحتوى', `d:${downloadId}:n`), cb('✖️ إغلاق', `d:${downloadId}:x`)]);
  return kb(...rows);
}
