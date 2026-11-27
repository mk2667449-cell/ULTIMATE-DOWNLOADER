import type { App } from '../app.ts';
import { toAppError } from '../utils/errors.ts';

/** Last line of defence for an update: log (redacted), tell the user generically, never throw. */
export async function handleUpdateError(app: App, error: unknown, chatId?: number): Promise<void> {
  const err = toAppError(error);
  await app.logger.error('update.failed', { code: err.code, message: err.message });
  if (chatId !== undefined) await app.replyError(chatId, err).catch(() => undefined);
}
