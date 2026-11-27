import type { App } from '../../app.ts';
import { resolveStaff } from '../../middleware/authorization.ts';
import { allowUpdate } from '../../middleware/rate-limit.ts';
import { AppError, toAppError } from '../../utils/errors.ts';
import type { TgCallbackQuery } from '../types.ts';
import { handleAdminCallback } from './admin.ts';
import { makeCallbackCtx } from './context.ts';
import type { CallbackCtx } from './context.ts';
import { handleSubscriptionCheck } from './link.ts';
import { handleUserMenu } from './start.ts';

async function handleDownloadCallback(ctx: CallbackCtx, parts: string[]): Promise<void> {
  const action = parts[1] ?? '';
  if (!/^\d{1,12}$/.test(parts[0] ?? '') || action === '') throw new AppError('JOB_NOT_FOUND');
  const id = Number(parts[0]);
  if (id <= 0) throw new AppError('JOB_NOT_FOUND');
  if (action === 'x') {
    await ctx.answer();
    if (ctx.messageId !== undefined) await ctx.app.tg.deleteMessage(ctx.chatId, ctx.messageId).catch(() => undefined);
    return;
  }
  await ctx.app.download.select(ctx.user, ctx.chatId, id, action, parts[2]);
  await ctx.answer(action === 'n' ? undefined : '⏳');
}

/** Routes callback queries. Identity always comes from Telegram's `from`, never from the callback data. */
export async function handleCallback(app: App, q: TgCallbackQuery): Promise<void> {
  const chatId = q.message?.chat.id ?? q.from.id;
  let ctx: CallbackCtx | undefined;
  try {
    if (q.message && q.message.chat.type !== 'private') {
      await app.tg.answerCallbackQuery(q.id).catch(() => undefined);
      return;
    }
    const { user } = await app.accounts.register(q.from);
    const staff = await resolveStaff(app, q.from.id);
    ctx = makeCallbackCtx(app, { user, staff, fromId: q.from.id, chatId, messageId: q.message?.message_id, queryId: q.id });

    if (user.is_banned && !staff) throw new AppError('BANNED');
    if (!staff && !(await allowUpdate(app, user.id))) {
      await ctx.answer('⏳');
      return;
    }
    if (!staff && (await app.settings.getBool('maintenance_mode'))) throw new AppError('MAINTENANCE');

    const [prefix = '', ...rest] = (q.data ?? '').split(':');
    let handled = false;
    switch (prefix) {
      case 'u':
        handled = await handleUserMenu(ctx, rest[0] ?? '');
        break;
      case 's':
        if (rest[0] === 'check') {
          await handleSubscriptionCheck(ctx);
          handled = true;
        }
        break;
      case 'd':
        await handleDownloadCallback(ctx, rest);
        handled = true;
        break;
      case 'a':
        handled = await handleAdminCallback(ctx, rest);
        break;
      default:
        break;
    }
    if (!handled) {
      await app.logger.warn('callback.unknown', { data: (q.data ?? '').slice(0, 64) });
      await ctx.answer();
    }
  } catch (e) {
    const err = toAppError(e);
    if (err.code === 'INTERNAL') await app.logger.error('callback.failed', { message: err.message, data: (q.data ?? '').slice(0, 64) });
    const text = (await app.errorPlain(err)).slice(0, 190);
    if (ctx) await ctx.answer(text, true);
    else await app.tg.answerCallbackQuery(q.id, text, true).catch(() => undefined);
  }
}
