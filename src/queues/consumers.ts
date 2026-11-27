import { App } from '../app.ts';
import type { AppOverrides } from '../app.ts';
import type { Env } from '../env.ts';
import type { BroadcastQueueMessage, DownloadQueueMessage } from '../types/index.ts';
import { runDownloadMessage } from './download.queue.ts';

/** Queue consumer (only active when the DOWNLOAD_QUEUE binding is configured, see wrangler.jsonc). */
export async function downloadQueueHandler(batch: MessageBatch<DownloadQueueMessage>, env: Env, ctx: ExecutionContext, overrides?: AppOverrides): Promise<void> {
  const app = new App(env, ctx, overrides);
  for (const message of batch.messages) {
    try {
      await runDownloadMessage(app, message.body);
      message.ack();
    } catch (e) {
      await app.logger.error('queue.download.failed', { attempts: message.attempts, error: e instanceof Error ? e : String(e) });
      message.retry({ delaySeconds: 10 });
    }
  }
}

/** Queue consumer: one chunk per message, re-enqueued with a delay until the broadcast is done. */
export async function broadcastQueueHandler(batch: MessageBatch<BroadcastQueueMessage>, env: Env, ctx: ExecutionContext, overrides?: AppOverrides): Promise<void> {
  const app = new App(env, ctx, overrides);
  for (const message of batch.messages) {
    try {
      const r = await app.broadcast.processChunk(message.body.broadcastId);
      if (!r.done) app.enqueueBroadcast(message.body, r.delaySec);
      message.ack();
    } catch (e) {
      await app.logger.error('queue.broadcast.failed', { attempts: message.attempts, error: e instanceof Error ? e : String(e) });
      message.retry({ delaySeconds: 15 });
    }
  }
}
