import { MAX_CALLBACK_BYTES } from '../constants.ts';
import type { InlineButton, InlineKeyboard } from '../telegram/types.ts';

/** Creates a callback button, enforcing Telegram's 64-byte limit at build time. */
export function cb(text: string, data: string): InlineButton {
  if (new TextEncoder().encode(data).length > MAX_CALLBACK_BYTES) {
    throw new Error(`callback_data too long (${data.length}): ${data}`);
  }
  return { text, callback_data: data };
}

export function urlButton(text: string, url: string): InlineButton {
  return { text, url };
}

export function kb(...rows: (InlineButton | undefined)[][]): InlineKeyboard {
  return {
    inline_keyboard: rows.map((r) => r.filter((b): b is InlineButton => b !== undefined)).filter((r) => r.length > 0),
  };
}
