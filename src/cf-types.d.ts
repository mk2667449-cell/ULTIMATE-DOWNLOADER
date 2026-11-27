// Minimal ambient declarations for the Cloudflare Workers bindings this project uses.
// They are intentionally small so type-checking works offline. You may replace this file with
// the output of `npx wrangler types` (or @cloudflare/workers-types) without changing any other file.

interface D1Meta {
  changes: number;
  last_row_id: number;
  duration?: number;
  rows_read?: number;
  rows_written?: number;
}
interface D1Result<T = unknown> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<D1Result<T>>;
  run(): Promise<D1Result<never>>;
}
interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<unknown>;
}
interface Queue<T = unknown> {
  send(message: T, options?: { delaySeconds?: number }): Promise<void>;
}
interface Message<T = unknown> {
  readonly id: string;
  readonly body: T;
  readonly attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}
interface MessageBatch<T = unknown> {
  readonly queue: string;
  readonly messages: readonly Message<T>[];
  ackAll(): void;
  retryAll(): void;
}
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}
interface ScheduledController {
  readonly scheduledTime: number;
  readonly cron: string;
}
