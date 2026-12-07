import type { App } from '../app.ts';
import { MB, TELEGRAM_URL_SEND_LIMIT } from '../constants.ts';
import type { DownloadRow } from '../database/repositories/downloads.repo.ts';
import { isUniqueViolation } from '../database/client.ts';
import { sanitizeUrl, fetchBounded, parseUserUrl } from '../downloader/validator.ts';
import { pickAudio, pickImages, pickVideo } from '../downloader/media.ts';
import { ar, cardText, infoText, signature } from '../i18n/ar.ts';
import { downloadCard } from '../keyboards/user.keyboard.ts';
import { kb, urlButton } from '../keyboards/common.ts';
import { TelegramApiError } from '../telegram/api.ts';
import type { MediaInput, TgMessage } from '../telegram/types.ts';
import type { MediaFormat, MediaInfo, Selection } from '../types/index.ts';
import { sha256Hex } from '../utils/crypto.ts';
import { AppError, toAppError } from '../utils/errors.ts';
import type { UserRow } from '../database/repositories/users.repo.ts';

const MAX_ATTEMPTS = 3;
/** Telegram file_ids of already-sent media are reused for a week: re-sending is instant and costs no download. */
const FILE_ID_TTL_SEC = 7 * 24 * 3600;
/** Error codes that are the user's/the content's "fault" and therefore not logged as system errors. */
const EXPECTED_ERRORS = new Set([
  'INVALID_URL', 'NO_URL', 'UNSAFE_URL', 'UNSUPPORTED_PLATFORM', 'UNSUPPORTED_CONTENT', 'PLATFORM_DISABLED',
  'CONTENT_UNAVAILABLE', 'CONTENT_PRIVATE', 'NO_MEDIA', 'FILE_TOO_LARGE', 'RATE_LIMITED', 'TOO_MANY_JOBS', 'DUPLICATE',
]);

function safeFileName(info: MediaInfo, fmt: MediaFormat): string {
  const base = (info.title ?? `${info.platform}-media`).replace(/[^\p{L}\p{N}._ -]+/gu, '').trim().slice(0, 60) || 'media';
  const ext = (fmt.ext ?? (fmt.kind === 'video' ? 'mp4' : fmt.kind === 'audio' ? 'mp3' : 'jpg')).replace(/[^a-z0-9]/gi, '').slice(0, 5);
  return `${base}.${ext}`;
}

export function describeSelection(sel: Selection): string {
  return sel.kind === 'video' ? (sel.height ? `video:${sel.height}p` : 'video:best') : sel.kind;
}

export class DownloadService {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  /* ───────────────────────── submit ───────────────────────── */

  /**
   * Creates a job for a link. Throws AppError for every user-facing rejection
   * (invalid/unsafe/unsupported link, duplicate, rate limit, too many jobs).
   */
  async submitLink(user: UserRow, chatId: number, rawUrl: string): Promise<number> {
    const url = parseUserUrl(rawUrl); // validates scheme/host safety (SSRF)
    const sanitized = sanitizeUrl(url);
    const detection = this.app.engine.detect(sanitized); // platform + content type, synchronous
    const dedupeKey = await sha256Hex(`${user.id}:${detection.parsed.canonicalUrl}`);

    if (await this.app.downloads.findActiveByDedupe(dedupeKey)) throw new AppError('DUPLICATE');

    const maxPerHour = await this.app.settings.getInt('max_requests_per_hour');
    const hit = await this.app.rateLimits.hit(`req:${user.id}`, 3600, this.app.now());
    if (hit.count > maxPerHour) {
      const minutes = Math.max(1, Math.ceil((hit.windowStart + 3600 - this.app.now()) / 60));
      throw new AppError('RATE_LIMITED', 'hourly limit', { params: { minutes } });
    }
    const maxJobs = await this.app.settings.getInt('max_concurrent_jobs');
    if ((await this.app.downloads.countRunningForUser(user.id)) >= maxJobs) throw new AppError('TOO_MANY_JOBS');

    const ttlMin = await this.app.settings.getInt('job_ttl_minutes');
    const now = this.app.now();
    const id = await this.app.downloads.create(
      { userId: user.id, chatId, sourceUrl: sanitized, platform: detection.provider.id, dedupeKey },
      now,
      now + ttlMin * 60,
    );
    if (id === null) throw new AppError('DUPLICATE');

    try {
      const status = await this.app.tg.sendMessage(chatId, ar.analyzing, { parseMode: 'HTML' });
      await this.app.downloads.patch(id, now, { status_message_id: status.message_id });
    } catch {
      // status message is cosmetic; the job continues without it
    }
    this.app.enqueueDownload({ type: 'analyze', downloadId: id });
    return id;
  }

  /* ───────────────────────── analysis ───────────────────────── */

  async runAnalysis(jobId: number): Promise<void> {
    const repo = this.app.downloads;
    const job = await repo.get(jobId);
    if (!job) return;
    if (job.attempts >= MAX_ATTEMPTS) {
      await this.fail(job, new AppError('INTERRUPTED', 'too many attempts'));
      return;
    }
    const started = Date.now();
    const now = this.app.now();
    if (!(await repo.transition(jobId, ['RECEIVED', 'VALIDATING', 'PROCESSING'], 'VALIDATING', now, {}, true))) return;

    try {
      const prepared = await this.app.engine.prepare(job.source_url);
      await repo.transition(jobId, ['VALIDATING'], 'PROCESSING', this.app.now(), {
        platform: prepared.provider.id,
        source_url: sanitizeUrl(prepared.detection.parsed.canonicalUrl),
      });
      const { info } = await this.app.engine.resolve(prepared);
      const moved = await repo.transition(jobId, ['PROCESSING'], 'READY', this.app.now(), {
        media_type: info.contentType,
        metadata: JSON.stringify(info),
        processing_ms: Date.now() - started,
      });
      if (!moved) return; // another invocation took over
      const fresh = await repo.get(jobId);
      if (fresh) await this.showCard(fresh, info, prepared.provider.displayName);
    } catch (e) {
      const current = await repo.get(jobId);
      if (!current) return;
      const err = toAppError(e);
      // Park temporary resolver failures and let Cron retry without asking the user to resend.
      if (err.retryable && current.attempts < MAX_ATTEMPTS) {
        const parked = await repo.transition(jobId, ['VALIDATING', 'PROCESSING'], 'RECEIVED', this.app.now());
        if (parked) {
          await this.app.logger.warn('download.retry_scheduled', { downloadId: jobId, platform: current.platform, code: err.code, attempt: current.attempts });
          this.app.waitUntil(this.app.engine.wakeResolver());
          if (current.status_message_id) {
            await this.app.tg.editMessageText(current.chat_id, current.status_message_id, ar.retrying, { parseMode: 'HTML' }).catch(() => undefined);
          }
          return;
        }
      }
      await this.alertOwnerIfMisconfigured(err);
      await this.fail(current, err);
    }
  }

  /** Configuration problems are invisible to end users, so notify the owner at most once every six hours. */
  private async alertOwnerIfMisconfigured(err: AppError): Promise<void> {
    const hints: Partial<Record<AppError['code'], string>> = {
      RESOLVER_NOT_CONFIGURED: 'المتغير <code>PROVIDER_API_URL</code> غير مضبوط أو لا يبدأ بـ https://',
      RESOLVER_MISCONFIGURED: 'عنوان <code>PROVIDER_API_URL</code> يرجع 404: تحقق من اسم خدمة Render والمسار.',
      RESOLVER_AUTH: 'مفتاح <code>RESOLVER_API_KEY</code> في Cloudflare لا يطابق مفتاح الخدمة في Render.',
    };
    const hint = hints[err.code];
    if (!hint) return;
    await this.app.notifyOwner('resolver-' + err.code, `⚠️ <b>خدمة التنزيل تحتاج إلى ضبط</b>\n\n${hint}\n\nافتح لوحة الإدارة ← حالة النظام ← اختبار خدمة التنزيل.`);
  }

  private async showCard(job: DownloadRow, info: MediaInfo, platformName: string): Promise<void> {
    const text = cardText(info, platformName);
    const keyboard = downloadCard(job.id, info);
    let shown = false;
    if (info.thumbnailUrl) {
      try {
        await this.app.tg.sendPhoto(job.chat_id, info.thumbnailUrl, { caption: text, parseMode: 'HTML', replyMarkup: keyboard });
        shown = true;
        if (job.status_message_id) await this.app.tg.deleteMessage(job.chat_id, job.status_message_id).catch(() => undefined);
      } catch {
        shown = false; // thumbnail could not be fetched by Telegram: fall back to a plain card
      }
    }
    if (shown) return;
    if (job.status_message_id) {
      try {
        await this.app.tg.editMessageText(job.chat_id, job.status_message_id, text, { parseMode: 'HTML', replyMarkup: keyboard });
        return;
      } catch {
        // message deleted by the user: send a fresh one below
      }
    }
    await this.app.tg.sendMessage(job.chat_id, text, { parseMode: 'HTML', replyMarkup: keyboard });
  }

  /** Marks the job FAILED and tells the user why (Arabic, admin-overridable messages). */
  async fail(job: DownloadRow, error: unknown): Promise<void> {
    const err = toAppError(error);
    await this.app.downloads.transition(
      job.id,
      ['RECEIVED', 'VALIDATING', 'PROCESSING', 'READY', 'SENDING', 'COMPLETED', 'FAILED'],
      'FAILED',
      this.app.now(),
      { error_code: err.code },
    );
    const details = { downloadId: job.id, platform: job.platform, code: err.code, message: err.message, url: job.source_url };
    if (EXPECTED_ERRORS.has(err.code)) await this.app.logger.info('download.failed', details);
    else await this.app.logger.error('download.failed', details);

    const text = await this.app.errorText(err);
    try {
      if (job.status_message_id) {
        await this.app.tg.editMessageText(job.chat_id, job.status_message_id, text, { parseMode: 'HTML' });
      } else {
        await this.app.tg.sendMessage(job.chat_id, text, { parseMode: 'HTML' });
      }
    } catch {
      await this.app.tg.sendMessage(job.chat_id, text, { parseMode: 'HTML' }).catch(() => undefined);
    }
  }

  /* ───────────────────────── selection & delivery ───────────────────────── */

  /**
   * Handles a button press on a card. Ownership, state and expiry are verified server-side;
   * callback data is never trusted. Returns the text to show for the 'info' action, if any.
   */
  async select(user: UserRow, chatId: number, jobId: number, action: string, arg: string | undefined): Promise<void> {
    const job = await this.app.downloads.get(jobId);
    if (!job || job.user_id !== user.id) throw new AppError('JOB_NOT_FOUND');
    if (job.status === 'EXPIRED') throw new AppError('JOB_EXPIRED');
    if (job.status === 'SENDING') throw new AppError('JOB_BUSY');
    if (['RECEIVED', 'VALIDATING', 'PROCESSING'].includes(job.status)) throw new AppError('JOB_BUSY');
    if (!job.metadata) throw new AppError('JOB_EXPIRED');
    if (job.expires_at < this.app.now()) throw new AppError('JOB_EXPIRED');

    const info = JSON.parse(job.metadata) as MediaInfo;
    const provider = this.app.engine.registry.byId(info.platform);

    if (action === 'n') {
      await this.app.tg.sendMessage(chatId, infoText(info, provider?.displayName ?? info.platform), { parseMode: 'HTML' });
      return;
    }

    let selection: Selection;
    if (action === 'v') selection = { kind: 'video' };
    else if (action === 'q') {
      const height = Number(arg);
      if (!Number.isInteger(height) || !info.formats.some((f) => f.kind === 'video' && f.height === height)) throw new AppError('NO_MEDIA');
      selection = { kind: 'video', height };
    } else if (action === 'a') selection = { kind: 'audio' };
    else if (action === 'i') selection = { kind: 'images' };
    else throw new AppError('JOB_NOT_FOUND');

    if (selection.kind === 'video' && !pickVideo(info, selection.height)) throw new AppError('NO_MEDIA');
    if (selection.kind === 'audio' && !pickAudio(info)) throw new AppError('NO_MEDIA');
    if (selection.kind === 'images' && pickImages(info).length === 0) throw new AppError('NO_MEDIA');

    let claimed: boolean;
    try {
      claimed = await this.app.downloads.transition(job.id, ['READY', 'COMPLETED', 'FAILED'], 'SENDING', this.app.now(), {
        selected_format: describeSelection(selection),
        error_code: null,
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new AppError('DUPLICATE');
      throw e;
    }
    if (!claimed) throw new AppError('JOB_BUSY');
    this.app.enqueueDownload({ type: 'deliver', downloadId: job.id, selection });
  }

  async runDelivery(jobId: number, selection: Selection): Promise<void> {
    const job = await this.app.downloads.get(jobId);
    if (!job || job.status !== 'SENDING' || !job.metadata) return;
    const info = JSON.parse(job.metadata) as MediaInfo;
    const started = Date.now();
    let tempId: number | undefined;
    try {
      tempId = (await this.app.tg.sendMessage(job.chat_id, ar.sending, { parseMode: 'HTML' })).message_id;
    } catch {
      tempId = undefined;
    }
    try {
      const developer = await this.app.settings.get('developer_name');
      const caption = signature(developer);
      let bytes: number | undefined;
      if (selection.kind === 'video') {
        const fmt = pickVideo(info, selection.height);
        if (!fmt) throw new AppError('NO_MEDIA');
        bytes = await this.sendOne(job.chat_id, 'video', fmt, info, caption, job.id);
      } else if (selection.kind === 'audio') {
        const fmt = pickAudio(info);
        if (!fmt) throw new AppError('NO_MEDIA');
        bytes = await this.sendOne(job.chat_id, 'audio', fmt, info, caption, job.id);
      } else {
        bytes = await this.sendImages(job.chat_id, pickImages(info), caption);
      }
      await this.app.downloads.transition(job.id, ['SENDING'], 'COMPLETED', this.app.now(), {
        file_size: bytes ?? null,
        processing_ms: (job.processing_ms ?? 0) + (Date.now() - started),
        completed_at: this.app.now(),
        error_code: null,
      });
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('SEND_FAILED', e instanceof Error ? e.message : String(e), { cause: e });
      if (err.code === 'FILE_TOO_LARGE') {
        const fmt = selection.kind === 'video' ? pickVideo(info, selection.height) : selection.kind === 'audio' ? pickAudio(info) : undefined;
        if (fmt) {
          await this.app.tg
            .sendMessage(job.chat_id, `${await this.app.errorText(err)}\n\nيمكنك تنزيله مباشرة من الرابط التالي:`, {
              parseMode: 'HTML',
              replyMarkup: kb([urlButton('⬇️ تنزيل مباشر', fmt.url)]),
            })
            .catch(() => undefined);
        }
        await this.app.downloads.transition(job.id, ['SENDING'], 'FAILED', this.app.now(), { error_code: err.code });
        await this.app.logger.info('download.failed', { downloadId: job.id, platform: job.platform, code: err.code });
      } else {
        const sending = await this.app.downloads.get(job.id);
        if (sending) await this.failDelivery(sending, err);
      }
    } finally {
      if (tempId !== undefined) await this.app.tg.deleteMessage(job.chat_id, tempId).catch(() => undefined);
    }
  }

  private async failDelivery(job: DownloadRow, err: AppError): Promise<void> {
    await this.app.downloads.transition(job.id, ['SENDING'], 'FAILED', this.app.now(), { error_code: err.code });
    await this.app.logger.error('download.send_failed', { downloadId: job.id, platform: job.platform, code: err.code, message: err.message });
    await this.app.tg.sendMessage(job.chat_id, await this.app.errorText(err), { parseMode: 'HTML' }).catch(() => undefined);
  }

  /**
   * Sends a video/audio file. A Telegram file_id from an earlier successful send of the same media is
   * tried first (instant, no download). Otherwise Telegram fetches URLs itself up to 20 MB; if that
   * fails or the file is bigger, the Worker downloads it (bounded by max_file_mb) and uploads it.
   */
  private async sendOne(chatId: number, kind: 'video' | 'audio', fmt: MediaFormat, info: MediaInfo, caption: string, jobId?: number): Promise<number | undefined> {
    const max = (await this.app.settings.getInt('max_file_mb')) * MB;
    const size = fmt.sizeBytes;
    if (size !== undefined && size > max) throw new AppError('FILE_TOO_LARGE', `size ${size} > ${max}`);
    const opts = {
      caption,
      parseMode: 'HTML' as const,
      ...(info.durationSec !== undefined ? { duration: Math.round(info.durationSec) } : {}),
      ...(kind === 'audio' && info.title ? { title: info.title.slice(0, 60) } : {}),
    };
    const send = (media: MediaInput): Promise<TgMessage> =>
      kind === 'video' ? this.app.tg.sendVideo(chatId, media, opts) : this.app.tg.sendAudio(chatId, media, opts);

    // file_id cache: best-effort in both directions, never allowed to break a delivery.
    const cacheKey = `fid:${await sha256Hex(`${info.canonicalUrl}|${kind}|${fmt.id}`)}`;
    const remember = async (msg: TgMessage): Promise<void> => {
      const fileId = kind === 'video' ? msg.video?.file_id : msg.audio?.file_id;
      if (!fileId) return;
      try {
        await this.app.cache.put(cacheKey, fileId, this.app.now() + FILE_ID_TTL_SEC);
      } catch {
        // cache write is optional
      }
    };
    const cachedId = await this.app.cache.get(cacheKey, this.app.now()).catch(() => null);
    if (cachedId) {
      try {
        await send(cachedId);
        return size;
      } catch (e) {
        if (e instanceof TelegramApiError && e.isUserUnreachable) throw new AppError('SEND_FAILED', e.message, { cause: e });
        // stale or rejected file_id: fall through to the normal path
      }
    }

    // X media URLs can expose transport playlists/fragment streams that Telegram may accept
    // as a file but cannot play. Always fetch X video through yt-dlp before uploading it.
    const useResolverProxy = kind === 'video' && Boolean(this.app.resolver.downloadMedia) &&
      (info.platform === 'tiktok' || info.platform === 'x');
    const mustProxyX = kind === 'video' && info.platform === 'x' && Boolean(this.app.resolver.downloadMedia);
    if (!mustProxyX && (size === undefined || size <= TELEGRAM_URL_SEND_LIMIT)) {
      try {
        await remember(await send(fmt.url));
        return size;
      } catch (e) {
        if (e instanceof TelegramApiError && e.isUserUnreachable) throw new AppError('SEND_FAILED', e.message, { cause: e });
        // otherwise fall through to the upload path
      }
    }
    const isXVideo = kind === 'video' && info.platform === 'x';
    const stageLog = async (event: string, details: Record<string, unknown> = {}): Promise<void> => {
      if (!isXVideo || jobId === undefined) return;
      await this.app.logger.info(event, { downloadId: jobId, platform: 'x', formatId: fmt.id, ...details }).catch(() => undefined);
    };
    const proxyStarted = Date.now();
    await stageLog('download.x.resolver_started');
    const blob = useResolverProxy
      ? await this.app.resolver.downloadMedia!(info.canonicalUrl, fmt.id, max, info.platform)
      : await fetchBounded(fmt.url, max, this.app.fetchImpl);
    await stageLog('download.x.resolver_completed', { bytes: blob.size, durationMs: Date.now() - proxyStarted });
    const uploadFormat = isXVideo ? { ...fmt, ext: 'mp4' } : fmt;
    const uploadStarted = Date.now();
    await stageLog('download.x.telegram_upload_started', { bytes: blob.size });
    try {
      await remember(await send({ data: blob, filename: safeFileName(info, uploadFormat) }));
      await stageLog('download.x.telegram_upload_completed', { durationMs: Date.now() - uploadStarted });
    } catch (e) {
      await stageLog('download.x.telegram_upload_failed', { durationMs: Date.now() - uploadStarted, error: e instanceof Error ? e.name : 'unknown' });
      throw new AppError('SEND_FAILED', e instanceof Error ? e.message : 'upload failed', { cause: e });
    }
    return blob.size;
  }

  private async sendImages(chatId: number, images: MediaFormat[], caption: string): Promise<number | undefined> {
    const known = images.reduce((s, f) => s + (f.sizeBytes ?? 0), 0);
    try {
      if (images.length === 1) {
        const only = images[0] as MediaFormat;
        await this.app.tg.sendPhoto(chatId, only.url, { caption, parseMode: 'HTML' });
      } else {
        for (let i = 0; i < images.length; i += 10) {
          const group = images.slice(i, i + 10).map((f) => f.url);
          await this.app.tg.sendMediaGroup(chatId, group, i === 0 ? caption : undefined);
        }
      }
      return known || undefined;
    } catch (e) {
      if (e instanceof TelegramApiError && e.isUserUnreachable) throw new AppError('SEND_FAILED', e.message, { cause: e });
      // Fallback: upload each image as a document (keeps original quality, avoids photo size limits).
      const max = (await this.app.settings.getInt('max_file_mb')) * MB;
      let total = 0;
      for (const [i, f] of images.entries()) {
        const blob = await fetchBounded(f.url, max, this.app.fetchImpl);
        total += blob.size;
        try {
          await this.app.tg.sendDocument(chatId, { data: blob, filename: `image-${i + 1}.${f.ext ?? 'jpg'}` }, i === 0 ? { caption, parseMode: 'HTML' } : {});
        } catch (err) {
          throw new AppError('SEND_FAILED', err instanceof Error ? err.message : 'upload failed', { cause: err });
        }
      }
      return total;
    }
  }

  /* ───────────────────────── maintenance (cron) ───────────────────────── */

  /** Re-runs analyses that stalled (worker restart / timeout) and fails sends that never finished. */
  async recoverStuck(): Promise<{ retried: number; failed: number }> {
    const now = this.app.now();
    let retried = 0;
    let failed = 0;
    for (const job of await this.app.downloads.stuck(now - 180)) {
      if (job.attempts >= MAX_ATTEMPTS) {
        await this.fail(job, new AppError('INTERRUPTED', 'stalled'));
        failed++;
      } else {
        await this.app.downloads.patch(job.id, now, {});
        this.app.enqueueDownload({ type: 'analyze', downloadId: job.id });
        retried++;
      }
    }
    // Jobs parked after a transient resolver failure are retried after a 15-second cooldown.
    for (const job of await this.app.downloads.dueRetries(now - 15)) {
      await this.app.downloads.patch(job.id, now, {});
      this.app.enqueueDownload({ type: 'analyze', downloadId: job.id });
      retried++;
    }
    // X transfers can legitimately spend several minutes in the Resolver and Telegram upload.
    // The Queue consumer allows 15 minutes; recover only after an 11-minute safety window.
    for (const job of await this.app.downloads.stuckSendingForPlatform('x', now - 660)) {
      await this.fail(job, new AppError('INTERRUPTED', 'X sending stalled'));
      failed++;
    }
    // Preserve the existing five-minute recovery window for TikTok, Instagram, Facebook and others.
    for (const job of await this.app.downloads.stuckSending(now - 300)) {
      if (job.platform === 'x') continue;
      await this.fail(job, new AppError('INTERRUPTED', 'sending stalled'));
      failed++;
    }
    return { retried, failed };
  }

  expireJobs(): Promise<number> {
    return this.app.downloads.expireOld(this.app.now());
  }
}
