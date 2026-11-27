import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import worker from '../src/index.ts';
import { handleWebhookRequest } from '../src/telegram/webhook.ts';
import { timingSafeEqualStr } from '../src/utils/crypto.ts';
import { Logger, redact, redactString } from '../src/utils/logger.ts';
import { ALICE, createHarness, tgUser } from './helpers/harness.ts';
import { RateLimitRepo } from '../src/database/repositories/rate-limit.repo.ts';

const ctx: ExecutionContext = { waitUntil: () => undefined, passThroughOnException: () => undefined };

function webhookRequest(body: unknown, headers: Record<string, string> = {}, method = 'POST'): Request {
  return new Request('https://bot.example.workers.dev/webhook', {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
}

const update = (id: number) => ({ update_id: id, message: { message_id: 1, from: tgUser(ALICE), chat: { id: ALICE, type: 'private' }, text: '/start' } });

describe('webhook authentication', () => {
  async function call(headers: Record<string, string>, body: unknown = update(1), method = 'POST', env?: Partial<Awaited<ReturnType<typeof createHarness>>['env']>) {
    const h = await createHarness({ ...(env ? { env } : {}) });
    const res = await handleWebhookRequest(webhookRequest(body, headers, method), h.env, ctx, { tg: h.tg, resolver: h.resolver, quietLogs: true });
    return { res, h };
  }

  it('accepts a request with the right secret token', async () => {
    const { res, h } = await call({ 'X-Telegram-Bot-Api-Secret-Token': 'test-secret' });
    assert.equal(res.status, 200);
    assert.ok(h.tg.lastText(ALICE).includes('ULTIMATE DOWNLOADER'));
  });
  it('rejects a missing token', async () => {
    const { res, h } = await call({});
    assert.equal(res.status, 403);
    assert.equal(h.tg.log.length, 0);
  });
  it('rejects a wrong token (including near-misses)', async () => {
    for (const t of ['wrong', 'test-secre', 'test-secret2', 'TEST-SECRET', '']) {
      const { res } = await call({ 'X-Telegram-Bot-Api-Secret-Token': t });
      assert.equal(res.status, 403, `token "${t}"`);
    }
  });
  it('fails closed when no secret is configured', async () => {
    const { res } = await call({ 'X-Telegram-Bot-Api-Secret-Token': '' }, update(1), 'POST', { TELEGRAM_WEBHOOK_SECRET: '' });
    assert.equal(res.status, 403);
  });
  it('rejects non-POST methods', async () => {
    const { res } = await call({ 'X-Telegram-Bot-Api-Secret-Token': 'test-secret' }, undefined, 'GET');
    assert.equal(res.status, 405);
  });
  it('rejects malformed bodies and oversized payloads', async () => {
    const h = { 'X-Telegram-Bot-Api-Secret-Token': 'test-secret' };
    assert.equal((await call(h, 'not json')).res.status, 400);
    assert.equal((await call(h, { hello: 'world' })).res.status, 400);
    assert.equal((await call(h, { update_id: 'x' })).res.status, 400);
    assert.equal((await call({ ...h, 'content-length': '5000000' })).res.status, 413);
  });
  it('processes a redelivered update only once', async () => {
    const h = await createHarness();
    const hdr = { 'X-Telegram-Bot-Api-Secret-Token': 'test-secret' };
    const run = () => handleWebhookRequest(webhookRequest(update(77), hdr), h.env, ctx, { tg: h.tg, resolver: h.resolver, quietLogs: true });
    await run();
    const sent = h.tg.log.length;
    assert.equal((await run()).status, 200);
    assert.equal(h.tg.log.length, sent, 'duplicate update must not trigger new messages');
  });
  it('timingSafeEqualStr compares correctly', async () => {
    assert.equal(await timingSafeEqualStr('abc', 'abc'), true);
    assert.equal(await timingSafeEqualStr('abc', 'abd'), false);
    assert.equal(await timingSafeEqualStr('abc', 'abcd'), false);
    assert.equal(await timingSafeEqualStr('', ''), true);
  });
});

describe('health endpoint and routing', () => {
  it('GET /health reports ok without leaking secrets', async () => {
    const h = await createHarness();
    const res = await worker.fetch(new Request('https://bot.example.workers.dev/health'), h.env, ctx);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['status'], 'ok');
    assert.equal(body['db'], true);
    const text = JSON.stringify(body);
    assert.ok(!text.includes(h.env.TELEGRAM_BOT_TOKEN));
    assert.ok(!text.includes('test-secret'));
  });
  it('reports degraded (503) when D1 is unreachable', async () => {
    const h = await createHarness();
    const broken = { ...h.env, DB: { prepare: () => { throw new Error('db down'); } } as unknown as D1Database };
    const res = await worker.fetch(new Request('https://bot.example.workers.dev/health'), broken, ctx);
    assert.equal(res.status, 503);
  });
  it('unknown paths return 404, wrong health method 405', async () => {
    const h = await createHarness();
    assert.equal((await worker.fetch(new Request('https://x.example.com/admin'), h.env, ctx)).status, 404);
    assert.equal((await worker.fetch(new Request('https://x.example.com/health', { method: 'POST' }), h.env, ctx)).status, 405);
  });
});

describe('logging never leaks secrets', () => {
  it('redacts bot tokens, bearer tokens and sensitive keys', () => {
    const token = '123456789:AAEhBP0av28ABCDEFGHIJKLMNOPQRSTUVWXY';
    assert.ok(!redactString(`https://api.telegram.org/bot${token}/getMe failed`).includes(token));
    assert.ok(!redactString('Authorization: Bearer abc.def.ghi').includes('abc.def.ghi'));
    const out = redact({ apiKey: 'k', nested: { password: 'p', ok: 'fine', TOKEN: 't' }, list: [{ secret: 's' }], msg: `error ${token}` }) as Record<string, unknown>;
    const json = JSON.stringify(out);
    for (const leaked of ['"k"', '"p"', '"t"', '"s"', token]) assert.ok(!json.includes(leaked), `leaked ${leaked}`);
    assert.ok(json.includes('fine'));
  });
  it('persists only warn/error entries, redacted', async () => {
    const stored: { level: string; event: string; details: string | null }[] = [];
    const logger = new Logger(async (level, event, details) => void stored.push({ level, event, details }), true);
    await logger.info('x', { a: 1 });
    await logger.warn('w', { password: 'hunter2', note: 'Bearer abcdef' });
    assert.equal(stored.length, 1);
    assert.ok(!stored[0]?.details?.includes('hunter2'));
    assert.ok(!stored[0]?.details?.includes('abcdef'));
  });
  it('a failing log sink never breaks the caller', async () => {
    const logger = new Logger(async () => { throw new Error('sink down'); }, true);
    await logger.error('x');
  });
  it('TelegramClient errors never contain the bot token', async () => {
    const { TelegramClient } = await import('../src/telegram/api.ts');
    const token = '123456789:AAEhBP0av28ABCDEFGHIJKLMNOPQRSTUVWXY';
    const client = new TelegramClient(token, async () => { throw new Error(`connect failed https://api.telegram.org/bot${token}/sendMessage`); });
    await assert.rejects(client.sendMessage(1, 'x'), (e: unknown) => e instanceof Error && !e.message.includes(token));
  });
});

describe('rate limiting and flood protection', () => {
  it('ignores a user that floods the bot (30 updates/minute) and recovers after the window', async () => {
    const h = await createHarness();
    for (let i = 0; i < 30; i++) await h.say(ALICE, '/start');
    const before = h.tg.of('message', ALICE).length;
    assert.equal(before, 30);
    await h.say(ALICE, '/start');
    assert.equal(h.tg.of('message', ALICE).length, before, 'the 31st update is ignored');
    h.advance(61);
    await h.say(ALICE, '/start');
    assert.equal(h.tg.of('message', ALICE).length, before + 1);
  });
  it('flood limits are per user', async () => {
    const h = await createHarness();
    for (let i = 0; i < 31; i++) await h.say(ALICE, '/start');
    await h.say(2002, '/start');
    assert.equal(h.tg.of('message', 2002).length, 1);
  });
  it('RateLimitRepo is usable directly', async () => {
    const h = await createHarness();
    const r = new RateLimitRepo(h.app().db);
    assert.equal((await r.hit('a', 10, 5)).count, 1);
  });
});

