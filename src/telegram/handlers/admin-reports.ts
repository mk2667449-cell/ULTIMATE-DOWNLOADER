import type { App } from '../../app.ts';
import type { DownloadLogRow, LogFilter } from '../../database/repositories/downloads.repo.ts';
import { cb, kb } from '../../keyboards/common.ts';
import { pager } from '../../keyboards/admin.keyboard.ts';
import { PLATFORM_IDS } from '../../types/index.ts';
import { escapeHtml, formatBytes, formatDateTime } from '../../utils/html.ts';
import { need } from './admin-core.ts';
import type { AdminCtx, AdminModule, Screen } from './admin-core.ts';

const PAGE_SIZE = 8;
const EXPORT_LIMIT = 5000;
const DAY = 86400;

type StatusCode = 'a' | 'o' | 'f';
const STATUS_LABEL: Record<StatusCode, string> = { a: 'الكل', o: '✅ الناجحة', f: '❌ الفاشلة' };
const STATUS_FILTER: Record<StatusCode, 'all' | 'ok' | 'fail'> = { a: 'all', o: 'ok', f: 'fail' };
const PERIODS: { d: number; label: string }[] = [
  { d: 1, label: '24 ساعة' },
  { d: 7, label: '7 أيام' },
  { d: 30, label: '30 يومًا' },
  { d: 0, label: 'الكل' },
];

interface LogQuery {
  status: StatusCode;
  platform: string; // '-' = all
  days: number; // 0 = all
}

function toFilter(app: App, q: LogQuery): LogFilter {
  return {
    status: STATUS_FILTER[q.status],
    ...(q.platform !== '-' ? { platform: q.platform } : {}),
    ...(q.days > 0 ? { sinceSec: app.now() - q.days * DAY } : {}),
  };
}

function parseQuery(parts: string[]): LogQuery {
  const status = (['a', 'o', 'f'] as const).find((s) => s === parts[0]) ?? 'a';
  const platform = (PLATFORM_IDS as readonly string[]).includes(parts[1] ?? '') ? (parts[1] as string) : '-';
  const days = [0, 1, 7, 30].includes(Number(parts[2])) ? Number(parts[2]) : 7;
  return { status, platform, days };
}

const qs = (q: LogQuery): string => `${q.status}:${q.platform}:${q.days}`;

function line(r: DownloadLogRow): string {
  const icon = r.status === 'COMPLETED' ? '✅' : r.status === 'FAILED' ? '❌' : r.status === 'EXPIRED' ? '⌛' : '⏳';
  const who = r.username ? `@${escapeHtml(r.username)}` : String(r.telegram_id);
  const extra = r.status === 'FAILED' && r.error_code ? ` · ${escapeHtml(r.error_code)}` : r.file_size ? ` · ${formatBytes(r.file_size)}` : '';
  return `${icon} #${r.id} ${escapeHtml(r.platform ?? '—')} · ${who}${extra}\n    ${formatDateTime(r.created_at)}${r.processing_ms ? ` · ${r.processing_ms}ms` : ''}`;
}

async function logsScreen(ctx: AdminCtx, q: LogQuery, page: number): Promise<Screen> {
  const { app, staff } = ctx;
  const filter = toFilter(app, q);
  const total = await app.downloads.countLogs(filter);
  const maxPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const p = Math.min(Math.max(0, page), maxPage);
  const rows = await app.downloads.logs(filter, PAGE_SIZE, p * PAGE_SIZE);
  const period = PERIODS.find((x) => x.d === q.days)?.label ?? '';
  const text = `📜 <b>سجل العمليات</b>\n\n🔎 الفلتر: ${STATUS_LABEL[q.status]} · ${q.platform === '-' ? 'كل المنصات' : escapeHtml(q.platform)} · ${period}\nالنتائج: ${total} — الصفحة ${p + 1}/${maxPage + 1}\n\n${rows.length ? rows.map(line).join('\n') : 'لا توجد عمليات مطابقة.'}`;
  const base = (over: Partial<LogQuery>): string => qs({ ...q, ...over });
  const statusRow = (['a', 'o', 'f'] as const).map((s) => cb(`${q.status === s ? '• ' : ''}${STATUS_LABEL[s]}`, `a:lg:${base({ status: s })}:0`));
  const periodRow = PERIODS.map((x) => cb(`${q.days === x.d ? '• ' : ''}${x.label}`, `a:lg:${base({ days: x.d })}:0`));
  return {
    text,
    keyboard: kb(
      statusRow,
      periodRow,
      [cb('🌐 تصفية بالمنصة', `a:lgp:${qs(q)}`)],
      pager(`a:lg:${qs(q)}`, p, total, PAGE_SIZE),
      [staff.permissions.has('logs.export') ? cb('📤 تصدير CSV', `a:lx:${qs(q)}`) : undefined],
      [cb('🔙 لوحة التحكم', 'a:home')],
    ),
  };
}

export async function renderUserLogs(ctx: AdminCtx, userId: number, page: number): Promise<Screen> {
  const { app } = ctx;
  const user = await app.users.getById(userId);
  const total = await app.downloads.countLogs({ userId });
  const maxPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const p = Math.min(Math.max(0, page), maxPage);
  const rows = await app.downloads.logs({ userId }, PAGE_SIZE, p * PAGE_SIZE);
  return {
    text: `📜 <b>سجل استخدام المستخدم</b> ${user ? `<code>${user.telegram_id}</code>` : ''}\nالعمليات: ${total} — الصفحة ${p + 1}/${maxPage + 1}\n\n${rows.length ? rows.map(line).join('\n') : 'لا توجد عمليات.'}`,
    keyboard: kb(pager(`a:ul:${userId}`, p, total, PAGE_SIZE), [cb('🔙 تفاصيل المستخدم', `a:u:${userId}`)]),
  };
}

/** Neutralizes spreadsheet formula injection and quotes CSV fields. */
export function csvCell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(rows: DownloadLogRow[]): string {
  const header = ['id', 'created_at', 'telegram_id', 'username', 'platform', 'media_type', 'status', 'source_url', 'file_size', 'error_code', 'processing_ms', 'completed_at'];
  const iso = (t: number | null): string => (t ? new Date(t * 1000).toISOString() : '');
  const body = rows.map((r) =>
    [r.id, iso(r.created_at), r.telegram_id, r.username, r.platform, r.media_type, r.status, r.source_url, r.file_size, r.error_code, r.processing_ms, iso(r.completed_at)]
      .map(csvCell)
      .join(','),
  );
  return `\uFEFF${[header.join(','), ...body].join('\r\n')}\r\n`;
}

/* ───────────────────────── statistics ───────────────────────── */

const PERIOD_DEFS: Record<string, { days: number | null; label: string }> = {
  d: { days: 1, label: 'اليوم (آخر 24 ساعة)' },
  w: { days: 7, label: 'الأسبوع (آخر 7 أيام)' },
  m: { days: 30, label: 'الشهر (آخر 30 يومًا)' },
  t: { days: null, label: 'الإجمالي' },
};

async function statsScreen(ctx: AdminCtx, key: string): Promise<Screen> {
  const { app } = ctx;
  const def = PERIOD_DEFS[key] ?? PERIOD_DEFS['d'];
  const k = key in PERIOD_DEFS ? key : 'd';
  const s = await app.stats.period(def?.days ?? 1);
  const o = await app.stats.overview();
  const growth = await app.stats.growth(7);
  const max = Math.max(1, ...growth.map((g) => g.c));
  const bar = (n: number): string => '▇'.repeat(Math.round((n / max) * 8)) || '▁';
  const platforms = s.platforms.length ? s.platforms.map((p, i) => `${i + 1}. ${escapeHtml(p.platform)} — ${p.c}`).join('\n') : '—';
  const top = s.topUsers.length ? s.topUsers.map((u, i) => `${i + 1}. ${u.username ? `@${escapeHtml(u.username)}` : u.telegram_id} — ${u.c}`).join('\n') : '—';
  const text = `📊 <b>الإحصائيات — ${def?.label ?? ''}</b>

🆕 مستخدمون جدد: <b>${s.newUsers}</b>
🟢 مستخدمون نشطون: <b>${s.activeUsers}</b>
📥 عمليات التحميل: <b>${s.total}</b>
✅ ناجحة: <b>${s.ok}</b>   ❌ فاشلة: <b>${s.failed}</b>
📈 معدل النجاح: <b>${s.successRate === null ? '—' : `${s.successRate}%`}</b>
⏱ متوسط وقت المعالجة: <b>${s.avgMs === null ? '—' : `${s.avgMs} ms`}</b>
⚙️ مهام متزامنة الآن: <b>${o.concurrent}</b>

🏆 <b>ترتيب المنصات:</b>
${platforms}

🔥 <b>أكثر المستخدمين نشاطًا:</b>
${top}

📈 <b>نمو المستخدمين (7 أيام):</b>
<code>${growth.map((g) => `${g.day.slice(5)} ${bar(g.c)} ${g.c}`).join('\n')}</code>`;
  const btn = (id: string, label: string): ReturnType<typeof cb> => cb(`${k === id ? '• ' : ''}${label}`, `a:st:${id}`);
  return {
    text,
    keyboard: kb([btn('d', 'يومي'), btn('w', 'أسبوعي'), btn('m', 'شهري'), btn('t', 'إجمالي')], [cb('🔙 لوحة التحكم', 'a:home')]),
  };
}

export const reportsModule: AdminModule = {
  async callback(ctx, parts) {
    const { app } = ctx;
    const section = parts[0];
    switch (section) {
      case 'lg': {
        need(ctx, 'logs.view');
        await ctx.answer();
        await ctx.show(await logsScreen(ctx, parseQuery(parts.slice(1, 4)), Number(parts[4]) || 0));
        return true;
      }
      case 'lgp': {
        need(ctx, 'logs.view');
        const q = parseQuery(parts.slice(1, 4));
        await ctx.answer();
        const rows = PLATFORM_IDS.map((id) => cb(id, `a:lg:${qs({ ...q, platform: id })}:0`));
        const grid: (typeof rows)[] = [];
        for (let i = 0; i < rows.length; i += 3) grid.push(rows.slice(i, i + 3));
        await ctx.show({
          text: '🌐 <b>اختر المنصة</b>',
          keyboard: kb([cb('كل المنصات', `a:lg:${qs({ ...q, platform: '-' })}:0`)], ...grid, [cb('🔙 السجل', `a:lg:${qs(q)}:0`)]),
        });
        return true;
      }
      case 'lx': {
        need(ctx, 'logs.export');
        const q = parseQuery(parts.slice(1, 4));
        await ctx.answer('جاري تجهيز الملف…');
        const rows = await app.downloads.logs(toFilter(app, q), EXPORT_LIMIT, 0);
        const csv = buildCsv(rows);
        await app.tg.sendDocument(
          ctx.chatId,
          { data: new Blob([csv], { type: 'text/csv' }), filename: `downloads-${new Date(app.now() * 1000).toISOString().slice(0, 10)}.csv` },
          { caption: `📤 تقرير العمليات (${rows.length} سجل)` },
        );
        await app.logger.info('admin.logs.exported', { by: ctx.staff.telegramId, rows: rows.length });
        return true;
      }
      case 'st': {
        need(ctx, 'stats.view');
        await ctx.answer();
        await ctx.show(await statsScreen(ctx, parts[1] ?? 'd'));
        return true;
      }
      default:
        return false;
    }
  },
};

