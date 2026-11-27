export function parseIntStrict(input: string, min: number, max: number): number | null {
  const trimmed = input.trim();
  if (!/^-?\d{1,15}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

export function isHttpsUrl(input: string): boolean {
  try {
    const u = new URL(input);
    return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Parses a Telegram numeric id (positive for users, negative for chats). */
export function parseTelegramId(input: string): number | null {
  return parseIntStrict(input, -9_999_999_999_999, 9_999_999_999_999);
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}
