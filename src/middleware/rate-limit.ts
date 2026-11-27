import type { App } from '../app.ts';

export const FLOOD_LIMIT_PER_MINUTE = 30;

/** Anti-spam: at most 30 updates per minute per (non-staff) user. Returns false when the update should be ignored. */
export async function allowUpdate(app: App, userId: number): Promise<boolean> {
  const { count } = await app.rateLimits.hit(`flood:${userId}`, 60, app.now());
  return count <= FLOOD_LIMIT_PER_MINUTE;
}
