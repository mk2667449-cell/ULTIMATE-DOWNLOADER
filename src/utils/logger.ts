export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const SENSITIVE_KEY = /token|secret|password|passwd|authorization|api[-_]?key|cookie|session|credential/i;
// No leading \b: Telegram URLs look like /bot<id>:<hash>/, where "t" and the first digit are both word characters.
const BOT_TOKEN = /\d{6,}:[A-Za-z0-9_-]{25,}/g;
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;

export function redactString(input: string): string {
  return input.replace(BOT_TOKEN, '[REDACTED_TOKEN]').replace(BEARER, 'Bearer [REDACTED]');
}

/** Recursively removes secrets from values before they are logged or stored. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[TRUNCATED]';
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value instanceof Error) return { name: value.name, message: redactString(value.message) };
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

export type LogSink = (level: LogLevel, event: string, detailsJson: string | null) => Promise<void>;

export class Logger {
  private readonly sink: LogSink | undefined;
  private readonly quiet: boolean;

  constructor(sink?: LogSink, quiet = false) {
    this.sink = sink;
    this.quiet = quiet;
  }

  async log(level: LogLevel, event: string, details?: Record<string, unknown>): Promise<void> {
    const safe = details ? (redact(details) as Record<string, unknown>) : undefined;
    if (!this.quiet) {
      const line = JSON.stringify({ level, event, ...safe });
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
      else console.log(line);
    }
    // Only warnings and errors are persisted in D1 (keeps writes low).
    if (this.sink && (level === 'warn' || level === 'error')) {
      try {
        const json = safe ? JSON.stringify(safe).slice(0, 2000) : null;
        await this.sink(level, event, json);
      } catch {
        // Logging must never break the request.
      }
    }
  }
  debug(event: string, details?: Record<string, unknown>): Promise<void> {
    return this.log('debug', event, details);
  }
  info(event: string, details?: Record<string, unknown>): Promise<void> {
    return this.log('info', event, details);
  }
  warn(event: string, details?: Record<string, unknown>): Promise<void> {
    return this.log('warn', event, details);
  }
  error(event: string, details?: Record<string, unknown>): Promise<void> {
    return this.log('error', event, details);
  }
}
