import { redactString } from '../utils/logger.ts';
import type {
  InlineKeyboard,
  MediaInput,
  SendOptions,
  TgChat,
  TgChatMember,
  TgMessage,
  TgUser,
  TgWebhookInfo,
} from './types.ts';

export class TelegramApiError extends Error {
  readonly method: string;
  readonly code: number;
  readonly description: string;
  readonly retryAfter: number | undefined;

  constructor(method: string, code: number, description: string, retryAfter?: number) {
    super(`Telegram ${method} failed (${code}): ${description}`);
    this.name = 'TelegramApiError';
    this.method = method;
    this.code = code;
    this.description = description;
    this.retryAfter = retryAfter;
  }

  /** The user blocked the bot / deleted the account / chat is gone: never retry. */
  get isUserUnreachable(): boolean {
    return (
      this.code === 403 ||
      /bot was blocked|user is deactivated|chat not found|bot can't initiate|PEER_ID_INVALID/i.test(this.description)
    );
  }
  get isRateLimited(): boolean {
    return this.code === 429;
  }
  get isNotModified(): boolean {
    return /message is not modified/i.test(this.description);
  }
}

/** Everything the application needs from Telegram. Tests provide an in-memory fake. */
export interface TelegramApi {
  sendMessage(chatId: number, text: string, opts?: SendOptions): Promise<TgMessage>;
  editMessageText(chatId: number, messageId: number, text: string, opts?: SendOptions): Promise<void>;
  deleteMessage(chatId: number, messageId: number): Promise<void>;
  answerCallbackQuery(id: string, text?: string, showAlert?: boolean): Promise<void>;
  getChatMember(chatId: number, userId: number): Promise<TgChatMember>;
  getChat(chatId: number | string): Promise<TgChat>;
  getMe(): Promise<TgUser>;
  sendPhoto(chatId: number, photo: MediaInput, opts?: SendOptions): Promise<TgMessage>;
  sendVideo(chatId: number, video: MediaInput, opts?: SendOptions): Promise<TgMessage>;
  sendAudio(chatId: number, audio: MediaInput, opts?: SendOptions): Promise<TgMessage>;
  sendDocument(chatId: number, document: MediaInput, opts?: SendOptions): Promise<TgMessage>;
  sendMediaGroup(chatId: number, photoUrls: string[], caption?: string): Promise<void>;
  copyMessage(chatId: number, fromChatId: number, messageId: number, replyMarkup?: InlineKeyboard): Promise<void>;
  getWebhookInfo(): Promise<TgWebhookInfo>;
}

interface ApiEnvelope<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

export class TelegramClient implements TelegramApi {
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(token: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init), timeoutMs = 20_000) {
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  private async request<T>(method: string, body: BodyInit, headers?: Record<string, string>, timeoutMs?: number): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: 'POST',
        body,
        headers,
        signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
      });
    } catch (e) {
      // Never leak the token (it is part of the URL) through error messages.
      throw new TelegramApiError(method, 0, redactString(e instanceof Error ? e.message : String(e)));
    }
    let data: ApiEnvelope<T>;
    try {
      data = (await res.json()) as ApiEnvelope<T>;
    } catch {
      throw new TelegramApiError(method, res.status, 'invalid JSON response');
    }
    if (!data.ok) {
      throw new TelegramApiError(method, data.error_code ?? res.status, data.description ?? 'unknown error', data.parameters?.retry_after);
    }
    return data.result as T;
  }

  private call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    return this.request<T>(method, JSON.stringify(params), { 'Content-Type': 'application/json' });
  }

  private upload<T>(method: string, field: string, media: { data: Blob; filename: string }, fields: Record<string, unknown>): Promise<T> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null) continue;
      form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    form.append(field, media.data, media.filename);
    return this.request<T>(method, form, undefined, 120_000);
  }

  private base(chatId: number, opts?: SendOptions): Record<string, unknown> {
    return {
      chat_id: chatId,
      parse_mode: opts?.parseMode,
      reply_markup: opts?.replyMarkup,
      link_preview_options: opts?.disablePreview ? { is_disabled: true } : undefined,
    };
  }

  sendMessage(chatId: number, text: string, opts?: SendOptions): Promise<TgMessage> {
    return this.call('sendMessage', { ...this.base(chatId, opts), text });
  }

  async editMessageText(chatId: number, messageId: number, text: string, opts?: SendOptions): Promise<void> {
    await this.call('editMessageText', { ...this.base(chatId, opts), message_id: messageId, text });
  }

  async deleteMessage(chatId: number, messageId: number): Promise<void> {
    await this.call('deleteMessage', { chat_id: chatId, message_id: messageId });
  }

  async answerCallbackQuery(id: string, text?: string, showAlert = false): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: id, text, show_alert: showAlert || undefined });
  }

  getChatMember(chatId: number, userId: number): Promise<TgChatMember> {
    return this.call('getChatMember', { chat_id: chatId, user_id: userId });
  }

  getChat(chatId: number | string): Promise<TgChat> {
    return this.call('getChat', { chat_id: chatId });
  }

  getMe(): Promise<TgUser> {
    return this.call('getMe', {});
  }

  private sendMedia(method: string, field: string, chatId: number, media: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    const fields = {
      ...this.base(chatId, opts),
      caption: opts?.caption,
      duration: opts?.duration,
      title: opts?.title,
      ...(field === 'video' ? { supports_streaming: true } : {}),
    };
    if (typeof media === 'string') return this.call(method, { ...fields, [field]: media });
    return this.upload(method, field, media, fields);
  }

  sendPhoto(chatId: number, photo: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.sendMedia('sendPhoto', 'photo', chatId, photo, opts);
  }
  sendVideo(chatId: number, video: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.sendMedia('sendVideo', 'video', chatId, video, opts);
  }
  sendAudio(chatId: number, audio: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.sendMedia('sendAudio', 'audio', chatId, audio, opts);
  }
  sendDocument(chatId: number, document: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.sendMedia('sendDocument', 'document', chatId, document, opts);
  }

  async sendMediaGroup(chatId: number, photoUrls: string[], caption?: string): Promise<void> {
    const media = photoUrls.slice(0, 10).map((url, i) => ({
      type: 'photo',
      media: url,
      ...(i === 0 && caption ? { caption, parse_mode: 'HTML' } : {}),
    }));
    await this.call('sendMediaGroup', { chat_id: chatId, media });
  }

  async copyMessage(chatId: number, fromChatId: number, messageId: number, replyMarkup?: InlineKeyboard): Promise<void> {
    await this.call('copyMessage', { chat_id: chatId, from_chat_id: fromChatId, message_id: messageId, reply_markup: replyMarkup });
  }

  getWebhookInfo(): Promise<TgWebhookInfo> {
    return this.call('getWebhookInfo', {});
  }
}
