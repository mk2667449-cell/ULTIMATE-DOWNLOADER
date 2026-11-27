import type { App } from '../app.ts';
import type { ChannelRow } from '../database/repositories/channels.repo.ts';
import { TelegramApiError } from '../telegram/api.ts';

export interface SubscriptionResult {
  ok: boolean;
  missing: ChannelRow[];
  /** Channels where the bot cannot verify membership (e.g. bot is not an admin). They are skipped. */
  unverifiable: ChannelRow[];
}

export class SubscriptionService {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  async isEnabled(): Promise<boolean> {
    return this.app.settings.getBool('force_sub_enabled');
  }

  /**
   * Verifies the REAL membership via getChatMember for every active channel.
   * Unverifiable channels (bot not admin / chat missing) never lock users out, but the owner is alerted.
   */
  async check(telegramUserId: number): Promise<SubscriptionResult> {
    if (!(await this.isEnabled())) return { ok: true, missing: [], unverifiable: [] };
    const channels = await this.app.channels.list(true);
    const missing: ChannelRow[] = [];
    const unverifiable: ChannelRow[] = [];
    const results = await Promise.all(
      channels.map(async (channel) => {
        try {
          const m = await this.app.tg.getChatMember(channel.chat_id, telegramUserId);
          const isMember =
            m.status === 'creator' || m.status === 'administrator' || m.status === 'member' || (m.status === 'restricted' && m.is_member === true);
          return { channel, state: isMember ? 'member' : 'missing' } as const;
        } catch (e) {
          return { channel, state: 'error', error: e } as const;
        }
      }),
    );
    for (const r of results) {
      if (r.state === 'missing') missing.push(r.channel);
      else if (r.state === 'error') {
        unverifiable.push(r.channel);
        const msg = r.error instanceof TelegramApiError ? r.error.description : 'unknown error';
        await this.app.channels.setHealth(r.channel.id, false, msg.slice(0, 200), this.app.now());
        await this.app.notifyOwner(
          `channel-${r.channel.id}`,
          `⚠️ <b>تنبيه الاشتراك الإجباري</b>\n\nلا يستطيع البوت التحقق من العضوية في القناة «${escape(r.channel.title)}».\nالسبب: ${escape(msg)}\n\nتأكد أن البوت مشرف في القناة. تم تجاوز هذه القناة مؤقتًا حتى لا يتعطل المستخدمون.`,
        );
      }
    }
    return { ok: missing.length === 0, missing, unverifiable };
  }

  /** Probes whether the bot can read members of a channel (used by the admin "test" button and the hourly cron). */
  async probe(channel: ChannelRow): Promise<{ ok: boolean; error?: string }> {
    try {
      const me = await this.app.tg.getMe();
      const m = await this.app.tg.getChatMember(channel.chat_id, me.id);
      const ok = m.status === 'administrator' || m.status === 'creator';
      await this.app.channels.setHealth(channel.id, ok, ok ? null : 'البوت ليس مشرفًا في القناة', this.app.now());
      return ok ? { ok } : { ok, error: 'البوت ليس مشرفًا في القناة' };
    } catch (e) {
      const msg = e instanceof TelegramApiError ? e.description : 'خطأ غير معروف';
      await this.app.channels.setHealth(channel.id, false, msg.slice(0, 200), this.app.now());
      return { ok: false, error: msg };
    }
  }
}

function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
