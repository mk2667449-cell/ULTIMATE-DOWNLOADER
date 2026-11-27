import { TelegramApiError } from '../../src/telegram/api.ts';
import type { TelegramApi } from '../../src/telegram/api.ts';
import type {
  InlineKeyboard,
  MediaInput,
  SendOptions,
  TgChat,
  TgChatMember,
  TgChatMemberStatus,
  TgMessage,
  TgUser,
  TgWebhookInfo,
} from '../../src/telegram/types.ts';

export interface Sent {
  kind: 'message' | 'edit' | 'photo' | 'video' | 'audio' | 'document' | 'mediaGroup' | 'copy' | 'delete' | 'answer';
  chatId: number;
  messageId?: number;
  text?: string;
  media?: string | { filename: string; size: number };
  mediaUrls?: string[];
  keyboard?: InlineKeyboard;
  opts?: SendOptions;
  fromChatId?: number;
  sourceMessageId?: number;
  callbackId?: string;
  alert?: boolean;
}

export class FakeTelegram implements TelegramApi {
  readonly log: Sent[] = [];
  private nextId = 5000;
  readonly botId = 777;
  /** `${chatId}:${userId}` -> status. Missing entries are "left". */
  readonly members = new Map<string, TgChatMemberStatus>();
  readonly chats = new Map<string | number, TgChat>();
  readonly botAdminChats = new Set<number>();
  /** getChatMember failures per chat id. */
  readonly memberErrors = new Map<number, TelegramApiError>();
  /** Hook that can throw to simulate per-chat send failures (blocked users, 429 …). */
  onSend: ((chatId: number, kind: Sent['kind']) => void) | undefined;
  /** When true, sending media by URL fails (forces the Worker upload fallback). */
  failUrlMedia = false;
  /** When true every upload (Blob) fails too. */
  failUploads = false;
  webhook: TgWebhookInfo = { url: 'https://example.workers.dev/webhook', pending_update_count: 0 };
  webhookFails = false;

  setMember(chatId: number, userId: number, status: TgChatMemberStatus): void {
    this.members.set(`${chatId}:${userId}`, status);
  }

  private record(entry: Sent): Sent {
    this.log.push(entry);
    return entry;
  }

  private msg(chatId: number): TgMessage {
    return { message_id: this.nextId++, chat: { id: chatId, type: 'private' } };
  }

  /** All entries of a kind (optionally for a chat). */
  of(kind: Sent['kind'], chatId?: number): Sent[] {
    return this.log.filter((e) => e.kind === kind && (chatId === undefined || e.chatId === chatId));
  }

  texts(chatId: number): string[] {
    return this.log.filter((e) => (e.kind === 'message' || e.kind === 'edit') && e.chatId === chatId).map((e) => e.text ?? '');
  }

  lastText(chatId: number): string {
    const t = this.texts(chatId);
    return t[t.length - 1] ?? '';
  }

  /** Last keyboard shown to a chat (from a message, edit or photo). */
  lastKeyboard(chatId: number): InlineKeyboard | undefined {
    for (let i = this.log.length - 1; i >= 0; i--) {
      const e = this.log[i];
      if (e && e.chatId === chatId && e.keyboard) return e.keyboard;
    }
    return undefined;
  }

  clear(): void {
    this.log.length = 0;
  }

  async sendMessage(chatId: number, text: string, opts?: SendOptions): Promise<TgMessage> {
    this.onSend?.(chatId, 'message');
    const m = this.msg(chatId);
    this.record({ kind: 'message', chatId, messageId: m.message_id, text, ...(opts?.replyMarkup ? { keyboard: opts.replyMarkup } : {}), ...(opts ? { opts } : {}) });
    return m;
  }

  async editMessageText(chatId: number, messageId: number, text: string, opts?: SendOptions): Promise<void> {
    this.onSend?.(chatId, 'edit');
    this.record({ kind: 'edit', chatId, messageId, text, ...(opts?.replyMarkup ? { keyboard: opts.replyMarkup } : {}), ...(opts ? { opts } : {}) });
  }

  async deleteMessage(chatId: number, messageId: number): Promise<void> {
    this.record({ kind: 'delete', chatId, messageId });
  }

  async answerCallbackQuery(id: string, text?: string, showAlert?: boolean): Promise<void> {
    this.record({ kind: 'answer', chatId: 0, callbackId: id, ...(text !== undefined ? { text } : {}), alert: showAlert ?? false });
  }

  async getChatMember(chatId: number, userId: number): Promise<TgChatMember> {
    const err = this.memberErrors.get(chatId);
    if (err) throw err;
    const user: TgUser = { id: userId };
    if (userId === this.botId) return { status: this.botAdminChats.has(chatId) ? 'administrator' : 'member', user };
    return { status: this.members.get(`${chatId}:${userId}`) ?? 'left', user };
  }

  async getChat(chatId: number | string): Promise<TgChat> {
    const chat = this.chats.get(chatId);
    if (!chat) throw new TelegramApiError('getChat', 400, 'Bad Request: chat not found');
    return chat;
  }

  async getMe(): Promise<TgUser> {
    return { id: this.botId, is_bot: true, username: 'test_bot' };
  }

  private media(kind: Sent['kind'], chatId: number, media: MediaInput, opts?: SendOptions): TgMessage {
    this.onSend?.(chatId, kind);
    if (typeof media === 'string' && this.failUrlMedia) {
      throw new TelegramApiError('send', 400, 'Bad Request: failed to get HTTP URL content');
    }
    if (typeof media !== 'string' && this.failUploads) throw new TelegramApiError('send', 400, 'Bad Request: upload rejected');
    const m = this.msg(chatId);
    this.record({
      kind,
      chatId,
      messageId: m.message_id,
      media: typeof media === 'string' ? media : { filename: media.filename, size: media.data.size },
      ...(opts?.caption !== undefined ? { text: opts.caption } : {}),
      ...(opts?.replyMarkup ? { keyboard: opts.replyMarkup } : {}),
      ...(opts ? { opts } : {}),
    });
    return m;
  }

  async sendPhoto(chatId: number, photo: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.media('photo', chatId, photo, opts);
  }
  async sendVideo(chatId: number, video: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.media('video', chatId, video, opts);
  }
  async sendAudio(chatId: number, audio: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.media('audio', chatId, audio, opts);
  }
  async sendDocument(chatId: number, document: MediaInput, opts?: SendOptions): Promise<TgMessage> {
    return this.media('document', chatId, document, opts);
  }

  async sendMediaGroup(chatId: number, photoUrls: string[], caption?: string): Promise<void> {
    this.onSend?.(chatId, 'mediaGroup');
    if (this.failUrlMedia) throw new TelegramApiError('sendMediaGroup', 400, 'Bad Request: failed to get HTTP URL content');
    this.record({ kind: 'mediaGroup', chatId, mediaUrls: photoUrls, ...(caption !== undefined ? { text: caption } : {}) });
  }

  async copyMessage(chatId: number, fromChatId: number, messageId: number, replyMarkup?: InlineKeyboard): Promise<void> {
    this.onSend?.(chatId, 'copy');
    this.record({ kind: 'copy', chatId, fromChatId, sourceMessageId: messageId, ...(replyMarkup ? { keyboard: replyMarkup } : {}) });
  }

  async getWebhookInfo(): Promise<TgWebhookInfo> {
    if (this.webhookFails) throw new TelegramApiError('getWebhookInfo', 500, 'boom');
    return this.webhook;
  }
}
