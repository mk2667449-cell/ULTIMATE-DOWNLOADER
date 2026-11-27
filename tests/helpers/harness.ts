import { App } from '../../src/app.ts';
import type { AppOverrides } from '../../src/app.ts';
import type { Env } from '../../src/env.ts';
import { processUpdate } from '../../src/telegram/webhook.ts';
import type { TgCallbackQuery, TgUpdate, TgUser } from '../../src/telegram/types.ts';
import { createTestDb } from './d1-mock.ts';
import type { MockD1 } from './d1-mock.ts';
import { FakeResolver } from './fake-resolver.ts';
import { FakeTelegram } from './fake-telegram.ts';

export const OWNER = 1000;
export const ALICE = 2001;
export const BOB = 2002;
export const MOD = 3001;
export const SUPPORT = 3002;
export const CHANNEL_A = -1001000000001;
export const CHANNEL_B = -1001000000002;

export type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

export interface Harness {
  d1: MockD1;
  tg: FakeTelegram;
  resolver: FakeResolver;
  env: Env;
  clock: { now: number };
  fetchHandler: { current: FetchHandler };
  /** A fresh App (like a new request in production). */
  app(): App;
  send(update: TgUpdate): Promise<void>;
  say(userId: number, text: string, extra?: Partial<TgUpdate['message']>): Promise<void>;
  /** Sends a non-text message (photo/video…) from a user. */
  sendRaw(userId: number, fields: Record<string, unknown>): Promise<number>;
  press(userId: number, data: string, messageId?: number): Promise<void>;
  advance(seconds: number): void;
  user(userId: number): Promise<{ id: number; telegram_id: number } | null>;
  lastAnswer(): { text?: string; alert?: boolean } | undefined;
  /** The same dependency overrides every simulated request uses (for calling handlers directly). */
  overrides(): AppOverrides;
}

let updateCounter = 1;
let queryCounter = 1;

export function tgUser(id: number): TgUser {
  return { id, first_name: `User${id}`, username: `user${id}` };
}

export async function createHarness(opts: { env?: Partial<Env>; overrides?: AppOverrides } = {}): Promise<Harness> {
  const d1 = createTestDb();
  const tg = new FakeTelegram();
  const resolver = new FakeResolver();
  const clock = { now: 1_800_000_000 };
  const fetchHandler: { current: FetchHandler } = {
    current: () => {
      throw new Error('unexpected network call in test');
    },
  };
  const env: Env = {
    DB: d1,
    TELEGRAM_BOT_TOKEN: '123456789:TEST_TOKEN_FOR_UNIT_TESTS_ONLY_abcdefghij',
    TELEGRAM_WEBHOOK_SECRET: 'test-secret',
    OWNER_ID: String(OWNER),
    ...opts.env,
  };
  // Simulated sleep: time passes on the fake clock (whole seconds), no real waiting.
  let sleepAcc = 0;
  const sleep = async (ms: number): Promise<void> => {
    sleepAcc += ms;
    while (sleepAcc >= 1000) {
      clock.now += 1;
      sleepAcc -= 1000;
    }
  };
  const makeApp = (): App =>
    new App(env, undefined, {
      tg,
      resolver,
      now: () => clock.now,
      sleep,
      quietLogs: true,
      fetch: (input, init) => Promise.resolve(fetchHandler.current(String(input), init)),
      ...opts.overrides,
    });

  const h: Harness = {
    d1,
    tg,
    resolver,
    env,
    clock,
    fetchHandler,
    app: makeApp,
    async send(update) {
      const app = makeApp();
      await processUpdate(app, update);
      await app.settle();
    },
    async say(userId, text, extra = {}) {
      await h.send({
        update_id: updateCounter++,
        message: { message_id: 10_000 + updateCounter, from: tgUser(userId), chat: { id: userId, type: 'private' }, text, ...extra },
      });
    },
    async sendRaw(userId, fields) {
      const messageId = 20_000 + updateCounter;
      await h.send({
        update_id: updateCounter++,
        message: { message_id: messageId, from: tgUser(userId), chat: { id: userId, type: 'private' }, ...fields },
      });
      return messageId;
    },
    async press(userId, data, messageId = 4242) {
      const q: TgCallbackQuery = {
        id: `q${queryCounter++}`,
        from: tgUser(userId),
        data,
        message: { message_id: messageId, chat: { id: userId, type: 'private' } },
      };
      await h.send({ update_id: updateCounter++, callback_query: q });
    },
    advance(seconds) {
      clock.now += seconds;
    },
    async user(userId) {
      return makeApp().users.getByTelegramId(userId);
    },
    overrides() {
      return { tg, resolver, now: () => clock.now, sleep, quietLogs: true, fetch: (input, init) => Promise.resolve(fetchHandler.current(String(input), init)), ...opts.overrides };
    },
    lastAnswer() {
      const a = tg.of('answer');
      const last = a[a.length - 1];
      return last ? { ...(last.text !== undefined ? { text: last.text } : {}), ...(last.alert !== undefined ? { alert: last.alert } : {}) } : undefined;
    },
  };
  return h;
}

/** Collects every callback_data in a keyboard. */
export function callbacksOf(kbd: { inline_keyboard: { callback_data?: string; url?: string; text: string }[][] } | undefined): string[] {
  return (kbd?.inline_keyboard ?? []).flat().flatMap((b) => (b.callback_data ? [b.callback_data] : []));
}

export function buttonTexts(kbd: { inline_keyboard: { text: string }[][] } | undefined): string[] {
  return (kbd?.inline_keyboard ?? []).flat().map((b) => b.text);
}

export function findCallback(kbd: Parameters<typeof callbacksOf>[0], predicate: (data: string) => boolean): string | undefined {
  return callbacksOf(kbd).find(predicate);
}
