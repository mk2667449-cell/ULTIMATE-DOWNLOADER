export const ERROR_CODES = [
  'INVALID_URL',
  'NO_URL',
  'UNSAFE_URL',
  'UNSUPPORTED_PLATFORM',
  'UNSUPPORTED_CONTENT',
  'PLATFORM_DISABLED',
  'RESOLVER_NOT_CONFIGURED',
  'RESOLVER_FAILED',
  'RESOLVER_TIMEOUT',
  'RESOLVER_BUSY',
  'RESOLVER_AUTH',
  'RESOLVER_MISCONFIGURED',
  'CONTENT_UNAVAILABLE',
  'CONTENT_PRIVATE',
  'NO_MEDIA',
  'FILE_TOO_LARGE',
  'SEND_FAILED',
  'RATE_LIMITED',
  'TOO_MANY_JOBS',
  'DUPLICATE',
  'JOB_EXPIRED',
  'JOB_BUSY',
  'JOB_NOT_FOUND',
  'FORBIDDEN',
  'BANNED',
  'MAINTENANCE',
  'INTERRUPTED',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  /** Extra values interpolated into the Arabic message (e.g. minutes to wait). */
  readonly params: Record<string, string | number>;

  constructor(
    code: ErrorCode,
    message?: string,
    options?: { retryable?: boolean; cause?: unknown; params?: Record<string, string | number> },
  ) {
    super(message ?? code, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.params = options?.params ?? {};
  }
}

export function toAppError(e: unknown, fallback: ErrorCode = 'INTERNAL'): AppError {
  if (e instanceof AppError) return e;
  const message = e instanceof Error ? e.message : String(e);
  return new AppError(fallback, message, { cause: e });
}
