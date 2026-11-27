import { APP_VERSION } from './constants.ts';
import type { Env } from './env.ts';
import { App } from './app.ts';
import { broadcastQueueHandler, downloadQueueHandler } from './queues/consumers.ts';
import { runScheduled } from './scheduled.ts';
import { handleWebhookRequest } from './telegram/webhook.ts';
import type { BroadcastQueueMessage, DownloadQueueMessage } from './types/index.ts';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });
      const ping = await new App(env, ctx).health.ping();
      return json({ status: ping.ok ? 'ok' : 'degraded', service: 'ultimate-social-downloader-bot', version: env.APP_VERSION ?? APP_VERSION, db: ping.ok, time: new Date().toISOString() }, ping.ok ? 200 : 503);
    }
    if (url.pathname === '/webhook') return handleWebhookRequest(request, env, ctx);
    if (url.pathname === '/') return new Response('ULTIMATE DOWNLOADER — SALEH AL-KHULAIFI', { status: 200 });
    return new Response('Not Found', { status: 404 });
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduled(env, ctx, controller.scheduledTime));
  },

  async queue(batch: MessageBatch<DownloadQueueMessage | BroadcastQueueMessage>, env: Env, ctx: ExecutionContext): Promise<void> {
    if (batch.queue.includes('broadcast')) await broadcastQueueHandler(batch as MessageBatch<BroadcastQueueMessage>, env, ctx);
    else await downloadQueueHandler(batch as MessageBatch<DownloadQueueMessage>, env, ctx);
  },
};
