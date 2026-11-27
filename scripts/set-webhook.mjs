#!/usr/bin/env node
// Registers / inspects / deletes the Telegram webhook.
// Usage:  TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... WORKER_URL=https://<name>.<sub>.workers.dev node scripts/set-webhook.mjs set
//         node scripts/set-webhook.mjs info | delete
// The values are read from the environment only (nothing is written to disk or printed).
const [, , action = 'info'] = process.argv;
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('TELEGRAM_BOT_TOKEN is required (export it in your shell; do not commit it).');
  process.exit(1);
}
const api = (method, body) =>
  fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then((r) => r.json());

if (action === 'set') {
  const base = process.env.WORKER_URL;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!base || !/^https:\/\//.test(base)) {
    console.error('WORKER_URL must be your https Worker URL, e.g. https://ultimate-social-downloader-bot.<account>.workers.dev');
    process.exit(1);
  }
  if (!secret || !/^[A-Za-z0-9_-]{16,256}$/.test(secret)) {
    console.error('TELEGRAM_WEBHOOK_SECRET must be 16-256 chars of A-Z a-z 0-9 _ - (same value as the Worker secret).');
    process.exit(1);
  }
  const res = await api('setWebhook', {
    url: `${base.replace(/\/+$/, '')}/webhook`,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
    max_connections: 40,
  });
  console.log(res.ok ? '✅ webhook set' : `❌ ${res.description}`);
  process.exit(res.ok ? 0 : 1);
} else if (action === 'delete') {
  const res = await api('deleteWebhook', { drop_pending_updates: false });
  console.log(res.ok ? '✅ webhook deleted' : `❌ ${res.description}`);
} else {
  const res = await api('getWebhookInfo');
  if (!res.ok) {
    console.error(`❌ ${res.description}`);
    process.exit(1);
  }
  const { url, pending_update_count, last_error_message, last_error_date } = res.result;
  console.log({ url, pending_update_count, last_error_message, last_error_date });
}
