import type { Env } from '../env.ts';
import { timingSafeEqualStr } from '../utils/crypto.ts';

/** Verifies Telegram's X-Telegram-Bot-Api-Secret-Token header. Fails closed when no secret is configured. */
export async function verifyWebhookSecret(request: Request, env: Env): Promise<boolean> {
  const expected = env.TELEGRAM_WEBHOOK_SECRET;
  if (!expected) return false;
  const provided = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!provided) return false;
  return timingSafeEqualStr(provided, expected);
}
