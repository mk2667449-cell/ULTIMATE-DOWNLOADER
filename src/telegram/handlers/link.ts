import type { App } from '../../app.ts';
import type { UserRow } from '../../database/repositories/users.repo.ts';
import { parseUserUrl, sanitizeUrl } from '../../downloader/validator.ts';
import { ar } from '../../i18n/ar.ts';
import { subscriptionKeyboard } from '../../keyboards/user.keyboard.ts';
import type { CallbackCtx } from './context.ts';

const PENDING_TTL_SEC = 3600;

/**
 * Entry point for a link sent by a user: validate -> forced-subscription check -> create job.
 * If the user is not subscribed the (sanitized) link is stored and resumed automatically after verification.
 */
export async function processLink(
  app: App,
  user: UserRow,
  chatId: number,
  rawUrl: string,
  opts: { skipSubscription?: boolean } = {},
): Promise<void> {
  try {
    const url = parseUserUrl(rawUrl); // invalid/unsafe links are rejected before asking for subscriptions
    const sanitized = sanitizeUrl(url);
    const detection = app.engine.detect(sanitized);

    // YouTube downloads are intentionally disabled by policy. Reject before subscription,
    // job creation, resolver calls, or any media processing.
    if (detection.provider.id === 'youtube') {
      await app.tg.sendMessage(
        chatId,
        [
          '⚖️ <b>تنبيه قانوني — تنزيل YouTube غير متاح</b>',
          '',
          'لا يوفّر هذا البوت خدمة تنزيل الفيديوهات أو الصوت من YouTube.',
          'قد يخالف تنزيل المحتوى دون إذن شروط YouTube وحقوق النشر، وقد يكون غير قانوني بحسب نوع المحتوى والقانون المعمول به.',
          '',
          'يمكنك مشاهدة المحتوى عبر تطبيق أو موقع YouTube الرسمي.',
          '',
          'نحترم حقوق أصحاب المحتوى وشروط المنصات.',
        ].join('\\n'),
        { parseMode: 'HTML' },
      );
      return;
    }

    if (!opts.skipSubscription) {
      const sub = await app.subscription.check(user.telegram_id);
      if (!sub.ok) {
        await app.pending.save(user.id, chatId, sanitized, app.now(), app.now() + PENDING_TTL_SEC);
        await app.tg.sendMessage(chatId, ar.subscriptionRequired, {
          parseMode: 'HTML',
          replyMarkup: subscriptionKeyboard(sub.missing),
        });
        return;
      }
    }
    await app.download.submitLink(user, chatId, sanitized);
  } catch (e) {
    await app.replyError(chatId, e);
  }
}

/** `s:check` — verifies the REAL membership (getChatMember); the callback itself proves nothing. */
export async function handleSubscriptionCheck(ctx: CallbackCtx): Promise<void> {
  const { app, user } = ctx;
  const sub = await app.subscription.check(ctx.fromId);
  if (!sub.ok) {
    await ctx.answer(ar.subscriptionStillMissingAlert, true);
    await ctx.show(`${ar.subscriptionRequired}\n\n${ar.subscriptionStillMissing}`, subscriptionKeyboard(sub.missing));
    return;
  }
  await ctx.answer('✅');
  const pending = await app.pending.take(user.id, app.now());
  if (!pending) {
    await ctx.show(ar.subscriptionVerifiedNoPending);
    return;
  }
  await ctx.show(`${ar.subscriptionVerified}\n${ar.resuming}`);
  await processLink(app, user, pending.chat_id, pending.url, { skipSubscription: true });
}
