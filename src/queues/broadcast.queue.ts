import type { App } from '../app.ts';
import type { BroadcastQueueMessage } from '../types/index.ts';

/** Without Queues the loop runs inside waitUntil (≈25 s budget) and Cron continues it every minute. */
export async function runBroadcastMessage(app: App, msg: BroadcastQueueMessage): Promise<void> {
  await app.broadcast.runLoop(msg.broadcastId, 25_000);
}
