// Minimal subset of the Telegram Bot API types used by this project.

export interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TgChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
}

export interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: TgChat;
  date?: number;
  text?: string;
  caption?: string;
  photo?: { file_id: string }[];
  video?: { file_id: string };
  audio?: { file_id: string };
  animation?: { file_id: string };
  document?: { file_id: string };
}

export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

export type TgChatMemberStatus = 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked';
export interface TgChatMember {
  status: TgChatMemberStatus;
  user: TgUser;
  is_member?: boolean;
}

export interface TgWebhookInfo {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  max_connections?: number;
}

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}
export interface InlineKeyboard {
  inline_keyboard: InlineButton[][];
}

export interface SendOptions {
  parseMode?: 'HTML';
  replyMarkup?: InlineKeyboard;
  disablePreview?: boolean;
  caption?: string;
  duration?: number;
  title?: string;
}

export type MediaInput = string | { data: Blob; filename: string };
