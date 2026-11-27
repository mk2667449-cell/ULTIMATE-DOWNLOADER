import type { App } from '../../app.ts';
import type { UserRow } from '../../database/repositories/users.repo.ts';
import type { Staff } from '../../middleware/authorization.ts';
import { TelegramApiError } from '../api.ts';
import type { InlineKeyboard } from '../types.ts';

export interface CallbackCtx {
  app: App;
  user: UserRow;
  staff: Staff | null;
  fromId: number;
  chatId: number;
  messageId: number | undefined;
  /** Answers the callback query once (later calls are ignored). */
  answer(text?: string, alert?: boolean): Promise<void>;
  /** Edits the message the button belongs to (falls back to sending a new message). */
  show(text: string, keyboard?: InlineKeyboard): Promise<void>;
}

export function makeCallbackCtx(
  app: App,
  base: { user: UserRow; staff: Staff | null; fromId: number; chatId: number; messageId: number | undefined; queryId: string },
): CallbackCtx {
  let answered = false;
  return {
    app,
    user: base.user,
    staff: base.staff,
    fromId: base.fromId,
    chatId: base.chatId,
    messageId: base.messageId,
    async answer(text, alert) {
      if (answered) return;
      answered = true;
      await app.tg.answerCallbackQuery(base.queryId, text, alert).catch(() => undefined);
    },
    async show(text, keyboard) {
      const opts = { parseMode: 'HTML' as const, ...(keyboard ? { replyMarkup: keyboard } : {}), disablePreview: true };
      if (base.messageId !== undefined) {
        try {
          await app.tg.editMessageText(base.chatId, base.messageId, text, opts);
          return;
        } catch (e) {
          if (e instanceof TelegramApiError && e.isNotModified) return;
          // message is a photo/was deleted: send a new one below
        }
      }
      await app.tg.sendMessage(base.chatId, text, opts);
    },
  };
}
