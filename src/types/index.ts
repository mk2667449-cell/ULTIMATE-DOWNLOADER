export const PLATFORM_IDS = [
  'tiktok',
  'instagram',
  'youtube',
  'facebook',
  'x',
  'pinterest',
  'reddit',
  'snapchat',
  'threads',
  'vimeo',
  'dailymotion',
  'twitch',
] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

export const JOB_STATUSES = [
  'RECEIVED',
  'VALIDATING',
  'PROCESSING',
  'READY',
  'SENDING',
  'COMPLETED',
  'FAILED',
  'EXPIRED',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
/** Statuses that count as "in flight" (not final). */
export const ACTIVE_STATUSES: readonly JobStatus[] = ['RECEIVED', 'VALIDATING', 'PROCESSING', 'READY', 'SENDING'];
/** Statuses where work is actually running on the server (not waiting for the user). */
export const RUNNING_STATUSES: readonly JobStatus[] = ['RECEIVED', 'VALIDATING', 'PROCESSING', 'SENDING'];

export type MediaKind = 'video' | 'audio' | 'image';
export type ContentType = 'video' | 'audio' | 'image' | 'album' | 'unknown';

export interface MediaFormat {
  id: string;
  kind: MediaKind;
  url: string;
  quality?: string;
  height?: number;
  ext?: string;
  sizeBytes?: number;
  mime?: string;
}

export interface MediaInfo {
  platform: PlatformId;
  canonicalUrl: string;
  contentType: ContentType;
  title?: string;
  author?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  formats: MediaFormat[];
}

export type Selection = { kind: 'video'; height?: number } | { kind: 'audio' } | { kind: 'images' };

export const ROLES = ['owner', 'admin', 'moderator', 'support'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'stats.view',
  'users.view',
  'users.ban',
  'users.note',
  'channels.manage',
  'logs.view',
  'logs.export',
  'broadcast.send',
  'settings.edit',
  'admins.manage',
  'system.view',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type DownloadQueueMessage =
  | { type: 'analyze'; downloadId: number }
  | { type: 'deliver'; downloadId: number; selection: Selection };
export type BroadcastQueueMessage = { type: 'chunk'; broadcastId: number };

export interface BroadcastButton {
  text: string;
  url: string;
}
export type NoticeKind = 'update' | 'maintenance' | 'important';
export type BroadcastContent =
  | { kind: 'copy'; fromChatId: number; messageId: number; buttons?: BroadcastButton[] }
  | { kind: 'notice'; notice: NoticeKind; text: string };
export type BroadcastType = 'text' | 'photo' | 'video' | 'buttons' | NoticeKind;
