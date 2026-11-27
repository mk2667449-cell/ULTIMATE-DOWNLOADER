import type { App } from '../app.ts';
import type { BroadcastRow } from '../database/repositories/broadcasts.repo.ts';
import { kb, urlButton } from '../keyboards/common.ts';
import { TelegramApiError } from '../telegram/api.ts';
import type { InlineKeyboard } from '../telegram/types.ts';
import type { BroadcastButton, BroadcastContent, BroadcastType, NoticeKind } from '../types/index.ts';
import { escapeHtml } from '../utils/html.ts';
import { isHttpsUrl } from '../utils/validation.ts';

const NOTICE_HEADER: Record<NoticeKind, string> = {
  update: '🆕 <b>إعلان تحديث جديد</b>',
  maintenance: '🛠 <b>إشعار صيانة</b>',
  important: '❗ <b>إشعار مهم</b>',
};

/** Parses admin input lines of the form `نص الزر | https://example.com`. */
export function parseButtons(input: string): { buttons: BroadcastButton[]; error?: string } {
  const buttons: BroadcastButton[] = [];
  for (const line of input.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const idx = line.lastIndexOf('|');
    if (idx < 1) return { buttons, error: `السطر غير صالح: ${line}` };
    const text = line.slice(0, idx).trim();
    const url = line.slice(idx + 1).trim();
    if (!text || [...text].length > 40) return { buttons, error: `نص الزر غير صالح: ${line}` };
    if (!isHttpsUrl(url)) return { buttons, error: `الرابط يجب أن يبدأ بـ https:// : ${line}` };
    buttons.push({ text, url });
  }
  if (buttons.length === 0) return { buttons, error: 'لم يتم إدخال أي زر.' };
  if (buttons.length > 6) return { buttons, error: 'الحد الأقصى 6 أزرار.' };
  return { buttons };
}

export class BroadcastService {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  private keyboardFor(buttons: BroadcastButton[] | undefined): InlineKeyboard | undefined {
    return buttons && buttons.length > 0 ? kb(...buttons.map((b) => [urlButton(b.text, b.url)])) : undefined;
  }

  /** Sends the broadcast content to one chat. Used for the admin preview and for every recipient. */
  async sendTo(chatId: number, content: BroadcastContent): Promise<void> {
    if (content.kind === 'copy') {
      await this.app.tg.copyMessage(chatId, content.fromChatId, content.messageId, this.keyboardFor(content.buttons));
    } else {
      await this.app.tg.sendMessage(chatId, `${NOTICE_HEADER[content.notice]}\n\n${escapeHtml(content.text)}`, { parseMode: 'HTML' });
    }
  }

  async start(adminId: number, type: BroadcastType, content: BroadcastContent): Promise<{ id: number; total: number }> {
    const res = await this.app.broadcasts.create(adminId, type, JSON.stringify(content), this.app.now());
    await this.app.logger.info('broadcast.started', { broadcastId: res.id, total: res.total, adminId });
    if (res.total === 0) await this.finalize((await this.app.broadcasts.get(res.id)) as BroadcastRow);
    else this.app.enqueueBroadcast({ type: 'chunk', broadcastId: res.id });
    return res;
  }

  /**
   * Sends one chunk (default 20 users, ~35 ms apart ≈ 28 msg/s, below Telegram's 30 msg/s limit).
   * Returns when the whole broadcast is done, or how many seconds to wait before the next chunk.
   */
  async processChunk(id: number): Promise<{ done: boolean; delaySec: number }> {
    const repo = this.app.broadcasts;
    const b = await repo.get(id);
    if (!b || b.status !== 'RUNNING') return { done: true, delaySec: 0 };
    const now = this.app.now();
    if (b.next_run_at > now) return { done: false, delaySec: b.next_run_at - now };

    const size = await this.app.settings.getInt('broadcast_batch_size');
    const recipients = await repo.claimChunk(id, size);
    if (recipients.length === 0) {
      await repo.failInterrupted(id);
      await this.finalize(b);
      return { done: true, delaySec: 0 };
    }
    const content = JSON.parse(b.message_content) as BroadcastContent;
    const updates: { id: number; status: 'SENT' | 'FAILED' | 'BLOCKED'; errorCode?: string }[] = [];
    const release: number[] = [];
    let retryAfter = 0;

    for (const r of recipients) {
      if (retryAfter > 0) {
        release.push(r.id);
        continue;
      }
      try {
        await this.sendTo(r.telegram_id, content);
        updates.push({ id: r.id, status: 'SENT' });
      } catch (e) {
        if (e instanceof TelegramApiError && e.isRateLimited) {
          retryAfter = Math.max(1, e.retryAfter ?? 5);
          release.push(r.id); // not sent: try again later
        } else if (e instanceof TelegramApiError && e.isUserUnreachable) {
          updates.push({ id: r.id, status: 'BLOCKED', errorCode: `TG_${e.code}` });
          await this.app.users.setBotBlocked(r.user_id, true);
        } else {
          updates.push({ id: r.id, status: 'FAILED', errorCode: e instanceof TelegramApiError ? `TG_${e.code}` : 'ERROR' });
        }
      }
      await this.app.sleep(35);
    }
    await repo.markRecipients(updates, this.app.now());
    await repo.release(release);
    await this.refreshCounters(id);

    if (retryAfter > 0) {
      await repo.delayUntil(id, this.app.now() + retryAfter + 1);
      return { done: false, delaySec: retryAfter + 1 };
    }
    const c = await repo.counts(id);
    if (c.pending === 0 && c.sending === 0) {
      await this.finalize(b);
      return { done: true, delaySec: 0 };
    }
    return { done: false, delaySec: 1 };
  }

  private async refreshCounters(id: number): Promise<void> {
    const c = await this.app.broadcasts.counts(id);
    await this.app.broadcasts.setCounters(id, { sent: c.sent, failed: c.failed, blocked: c.blocked });
  }

  /** Marks it COMPLETED (once) and sends the final report to the admin who launched it. */
  async finalize(b: BroadcastRow): Promise<void> {
    await this.refreshCounters(b.id);
    if (!(await this.app.broadcasts.finish(b.id, 'COMPLETED', this.app.now()))) return;
    await this.report(b.id);
  }

  async cancel(id: number): Promise<boolean> {
    const b = await this.app.broadcasts.get(id);
    if (!b) return false;
    await this.refreshCounters(id);
    const ok = await this.app.broadcasts.finish(id, 'CANCELLED', this.app.now());
    if (ok) await this.report(id);
    return ok;
  }

  reportText(b: BroadcastRow): string {
    const rate = b.total_targets === 0 ? 0 : Math.round((b.success_count / b.total_targets) * 1000) / 10;
    const title = b.status === 'CANCELLED' ? '⏹ <b>تم إلغاء البث</b>' : '📣 <b>اكتمل البث الجماعي</b>';
    return `${title} (#${b.id})\n\n🎯 إجمالي المستهدفين: ${b.total_targets}\n✅ تم الإرسال: ${b.success_count}\n❌ فشل الإرسال: ${b.failure_count}\n🚫 مستخدمون غير متاحون: ${b.blocked_count}\n📈 نسبة النجاح: ${rate}%`;
  }

  private async report(id: number): Promise<void> {
    const b = await this.app.broadcasts.get(id);
    if (!b) return;
    await this.app.tg.sendMessage(b.admin_id, this.reportText(b), { parseMode: 'HTML' }).catch(() => undefined);
  }

  /** Runs chunks until done or until the time budget is used (used by waitUntil mode and by Cron). */
  async runLoop(id: number, budgetMs: number): Promise<void> {
    const started = Date.now();
    for (;;) {
      const r = await this.processChunk(id);
      if (r.done) return;
      if (Date.now() - started + r.delaySec * 1000 > budgetMs) return; // Cron will continue it
      if (r.delaySec > 0) await this.app.sleep(r.delaySec * 1000);
    }
  }

  /** Cron entry point: continues every running broadcast whose delay has elapsed. */
  async pumpAll(budgetMs: number): Promise<number> {
    const running = await this.app.broadcasts.running(this.app.now());
    for (const b of running) await this.runLoop(b.id, budgetMs);
    return running.length;
  }
}
