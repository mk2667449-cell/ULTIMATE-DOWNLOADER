import type { App } from '../../app.ts';
import { extractFirstUrl } from '../../downloader/validator.ts';
import { ar } from '../../i18n/ar.ts';
import { resolveStaff } from '../../middleware/authorization.ts';
import { allowUpdate } from '../../middleware/rate-limit.ts';
import { AppError } from '../../utils/errors.ts';
import type { TgMessage } from '../types.ts';
import { handleAdminInput, showAdminHomeForMessage } from './admin.ts';
import { processLink } from './link.ts';
import { sendWelcome } from './start.ts';

export function parseCommand(text: string): string | undefined {
  const m = /^\/([a-z_]{1,32})(?:@\w+)?(?:\s|$)/i.exec(text);
  return m?.[1]?.toLowerCase();
}

export async function handleMessage(app: App, msg: TgMessage): Promise<void> {
  const from = msg.from;
  if (msg.chat.type !== 'private' || !from || from.is_bot) return; // the bot only serves private chats
  const chatId = msg.chat.id;

  const { user } = await app.accounts.register(from);
  const staff = await resolveStaff(app, from.id);

  if (user.is_banned && !staff) {
    await app.tg.sendMessage(chatId, await app.errorText(new AppError('BANNED')), { parseMode: 'HTML' });
    return;
  }
  if (!staff && !(await allowUpdate(app, user.id))) return; // staff are exempt from the anti-flood limit

  const text = (msg.text ?? '').trim();
  const command = parseCommand(text);

  if (staff) {
    if (command === 'cancel') {
      await app.adminState.clear(from.id);
      await app.tg.sendMessage(chatId, '✅ تم إلغاء العملية الحالية.');
      return;
    }
    const state = await app.adminState.get(from.id);
    if (state && command === undefined) {
      await handleAdminInput(app, staff, msg, state);
      return;
    }
    if (state) await app.adminState.clear(from.id); // any command abandons the pending admin input
  } else if (await app.settings.getBool('maintenance_mode')) {
    await app.tg.sendMessage(chatId, await app.errorText(new AppError('MAINTENANCE')), { parseMode: 'HTML' });
    return;
  }

  if (command === 'start' || command === 'help') {
    await sendWelcome(app, chatId, staff !== null);
    return;
  }
  if (command === 'admin') {
    if (staff) await showAdminHomeForMessage(app, staff, chatId);
    else await app.tg.sendMessage(chatId, ar.genericPrompt);
    return;
  }
  if (command) {
    await app.tg.sendMessage(chatId, ar.genericPrompt);
    return;
  }

  const url = extractFirstUrl(text);
  if (!url) {
    await app.replyError(chatId, new AppError('NO_URL'));
    return;
  }
  await processLink(app, user, chatId, url);
}
