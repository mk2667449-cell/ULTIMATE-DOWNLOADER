import { App } from '../app.ts';
import type { AppOverrides } from '../app.ts';
import type { Env } from '../env.ts';
import { verifyWebhookSecret } from '../middleware/authentication.ts';
import { handleUpdateError } from '../middleware/error-handler.ts';
import { handleCallback } from './handlers/callbacks.ts';
import { handleMessage } from './handlers/messages.ts';
import type { TgUpdate } from './types.ts';

const MAX_BODY_BYTES = 1_000_000;

/** Processes one update. Never throws: failures are logged and (when possible) reported to the user. */
export async function processUpdate(app: App, update: TgUpdate): Promise<void> {
  try {
    // Telegram redelivers updates on timeouts; each update_id is processed exactly once.
    if (!(await app.updates.markProcessed(update.update_id, app.now()))) return;
    if (update.callback_query) await handleCallback(app, update.callback_query);
    else if (update.message) await handleMessage(app, update.message);
  } catch (e) {
    const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
    await handleUpdateError(app, e, chatId);
  }
}

export async function handleWebhookRequest(request: Request, env: Env, ctx: ExecutionContext, overrides?: AppOverrides): Promise<Response> {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });
  if (!(await verifyWebhookSecret(request, env))) return new Response('Forbidden', { status: 403 });

  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) return new Response('Payload Too Large', { status: 413 });

  let update: TgUpdate;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return new Response('Payload Too Large', { status: 413 });
    update = JSON.parse(text) as TgUpdate;
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
  if (!update || typeof update.update_id !== 'number' || !Number.isSafeInteger(update.update_id)) {
    return new Response('Bad Request', { status: 400 });
  }

  const app = new App(env, ctx, overrides);
  await processUpdate(app, update);
  return new Response('ok', { status: 200 });
}
