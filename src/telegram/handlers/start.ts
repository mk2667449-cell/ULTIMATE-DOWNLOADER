import type { App } from '../../app.ts';
import { aboutText, ar, renderWelcome, supportText } from '../../i18n/ar.ts';
import { backToMenu, mainMenu, supportMenu } from '../../keyboards/user.keyboard.ts';
import { escapeHtml, formatDateTime } from '../../utils/html.ts';
import { APP_VERSION } from '../../constants.ts';
import type { CallbackCtx } from './context.ts';

async function welcomeContent(app: App, isStaff: boolean): Promise<{ text: string; keyboard: ReturnType<typeof mainMenu> }> {
  const developer = await app.settings.get('developer_name');
  const text = renderWelcome(await app.settings.get('welcome_message'), { developer });
  const supportUrl = await app.settings.get('support_url');
  return { text, keyboard: mainMenu({ isAdmin: isStaff, supportUrl }) };
}

export async function sendWelcome(app: App, chatId: number, isStaff: boolean): Promise<void> {
  const { text, keyboard } = await welcomeContent(app, isStaff);
  await app.tg.sendMessage(chatId, text, { parseMode: 'HTML', replyMarkup: keyboard, disablePreview: true });
}

/** Handles the `u:*` main-menu buttons. Menus are edited in place to avoid flooding the chat. */
export async function handleUserMenu(ctx: CallbackCtx, action: string): Promise<boolean> {
  const { app } = ctx;
  await ctx.answer();
  switch (action) {
    case 'home': {
      const { text, keyboard } = await welcomeContent(app, ctx.staff !== null);
      await ctx.show(text, keyboard);
      return true;
    }
    case 'dl':
      await ctx.show(ar.sendLinkPrompt, backToMenu());
      return true;
    case 'pl': {
      const lines: string[] = [];
      for (const p of app.engine.registry.all()) {
        const enabled = await app.settings.isPlatformEnabled(p.id);
        const caps = [p.capabilities.video ? '🎬' : '', p.capabilities.audio ? '🎵' : '', p.capabilities.images ? '🖼' : ''].filter(Boolean).join(' ');
        lines.push(`${enabled ? '✅' : '⏸'} ${escapeHtml(p.displayName)}  ${caps}`);
      }
      const warn = app.engine.resolverConfigured ? '' : ar.resolverMissing;
      await ctx.show(`${ar.platformsHeader}\n\n${lines.join('\n')}\n${ar.platformsFooter}${warn}`, backToMenu());
      return true;
    }
    case 'st': {
      const s = await app.stats.userStats(ctx.user.id);
      const text =
        s.total === 0
          ? `📊 <b>إحصائياتي</b>\n\n${ar.noStatsYet}`
          : `📊 <b>إحصائياتي</b>\n\n📥 إجمالي العمليات: ${s.total}\n✅ الناجحة: ${s.ok}\n❌ الفاشلة: ${s.failed}\n🏆 منصتك الأكثر استخدامًا: ${escapeHtml(s.topPlatform ?? '—')}\n📅 أول عملية: ${formatDateTime(s.firstAt)}`;
      await ctx.show(text, backToMenu());
      return true;
    }
    case 'ab': {
      const developer = await app.settings.get('developer_name');
      await ctx.show(aboutText(app.env.APP_VERSION ?? APP_VERSION, developer), backToMenu());
      return true;
    }
    case 'sp': {
      const url = await app.settings.get('support_url');
      await ctx.show(supportText(url), supportMenu(url));
      return true;
    }
    default:
      return false;
  }
}
