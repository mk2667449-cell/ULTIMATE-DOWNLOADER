import { DEFAULT_DEVELOPER } from '../constants.ts';
import type { SettingsRepo } from '../database/repositories/settings.repo.ts';
import { DEFAULT_WELCOME } from '../i18n/ar.ts';
import { PLATFORM_IDS } from '../types/index.ts';
import type { PlatformId } from '../types/index.ts';
import { ERROR_CODES } from '../utils/errors.ts';
import type { ErrorCode } from '../utils/errors.ts';
import { isHttpsUrl } from '../utils/validation.ts';

export type SettingType = 'text' | 'int' | 'bool';
export interface SettingDef {
  type: SettingType;
  default: string;
  label: string;
  min?: number;
  max?: number;
  maxLen?: number;
}

export const SETTING_DEFS = {
  welcome_message: { type: 'text', default: DEFAULT_WELCOME, label: 'رسالة الترحيب', maxLen: 1500 },
  developer_name: { type: 'text', default: DEFAULT_DEVELOPER, label: 'اسم المطور الظاهر', maxLen: 80 },
  support_url: { type: 'text', default: '', label: 'رابط الدعم الفني (https)', maxLen: 200 },
  force_sub_enabled: { type: 'bool', default: '1', label: 'الاشتراك الإجباري' },
  maintenance_mode: { type: 'bool', default: '0', label: 'وضع الصيانة' },
  max_requests_per_hour: { type: 'int', default: '20', label: 'الحد الأقصى للطلبات لكل مستخدم/ساعة', min: 1, max: 1000 },
  max_concurrent_jobs: { type: 'int', default: '2', label: 'الحد الأقصى للمهام المتزامنة لكل مستخدم', min: 1, max: 10 },
  job_ttl_minutes: { type: 'int', default: '30', label: 'مدة صلاحية المهمة (دقائق)', min: 5, max: 1440 },
  // Capped at 40 MB: the Worker buffers uploads in memory (128 MB limit) and Telegram caps bot uploads at 50 MB.
  max_file_mb: { type: 'int', default: '30', label: 'الحد الأقصى لحجم الملف (MB)', min: 1, max: 40 },
  broadcast_batch_size: { type: 'int', default: '20', label: 'حجم دفعة البث', min: 1, max: 40 },
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTING_DEFS;
export const SETTING_KEYS = Object.keys(SETTING_DEFS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFS, key);
}

export const platformKey = (id: PlatformId): string => `platform.${id}.enabled`;
export const errorKey = (code: ErrorCode): string => `err.${code}`;

/** Parses a comma-separated list of platform ids (e.g. the COMING_SOON_PLATFORMS variable). */
export function parsePlatformList(raw: string | undefined): ReadonlySet<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0),
  );
}

export class SettingsService {
  private readonly repo: SettingsRepo;
  private readonly now: () => number;
  private readonly comingSoon: ReadonlySet<string>;
  private cache: Map<string, string> | undefined;

  constructor(repo: SettingsRepo, now: () => number, comingSoon: ReadonlySet<string> = new Set()) {
    this.repo = repo;
    this.now = now;
    this.comingSoon = comingSoon;
  }

  private async load(): Promise<Map<string, string>> {
    if (!this.cache) this.cache = await this.repo.getAll();
    return this.cache;
  }

  /** Reads any stored key (including dynamic ones) or returns the fallback. */
  async getRaw(key: string, fallback = ''): Promise<string> {
    return (await this.load()).get(key) ?? fallback;
  }

  async get(key: SettingKey): Promise<string> {
    return (await this.load()).get(key) ?? SETTING_DEFS[key].default;
  }

  async getBool(key: SettingKey): Promise<boolean> {
    return (await this.get(key)) === '1';
  }

  async getInt(key: SettingKey): Promise<number> {
    const def = SETTING_DEFS[key];
    const n = Number(await this.get(key));
    return Number.isFinite(n) ? n : Number(def.default);
  }

  /**
   * Validates and stores a static setting. Returns an Arabic error message when the value is invalid,
   * or null on success.
   */
  async set(key: SettingKey, input: string): Promise<string | null> {
    const def: SettingDef = SETTING_DEFS[key];
    let value = input.trim();
    if (def.type === 'bool') {
      if (!['0', '1', 'true', 'false', 'on', 'off'].includes(value.toLowerCase())) return 'قيمة غير صالحة (استخدم 1 أو 0).';
      value = ['1', 'true', 'on'].includes(value.toLowerCase()) ? '1' : '0';
    } else if (def.type === 'int') {
      if (!/^\d{1,6}$/.test(value)) return 'أدخل رقمًا صحيحًا.';
      const n = Number(value);
      if (def.min !== undefined && n < def.min) return `الحد الأدنى ${def.min}.`;
      if (def.max !== undefined && n > def.max) return `الحد الأقصى ${def.max}.`;
      value = String(n);
    } else {
      if (value.length === 0 && key !== 'support_url') return 'القيمة لا يمكن أن تكون فارغة.';
      if (def.maxLen !== undefined && [...value].length > def.maxLen) return `الحد الأقصى ${def.maxLen} حرفًا.`;
      if (key === 'support_url' && value !== '' && !isHttpsUrl(value)) return 'يجب أن يكون الرابط صالحًا ويبدأ بـ https://';
    }
    await this.repo.set(key, value, this.now());
    this.cache?.set(key, value);
    return null;
  }

  async toggle(key: SettingKey): Promise<boolean> {
    const next = !(await this.getBool(key));
    await this.set(key, next ? '1' : '0');
    return next;
  }

  async reset(key: string): Promise<void> {
    await this.repo.delete(key);
    this.cache?.delete(key);
  }

  /** A platform listed in COMING_SOON_PLATFORMS is off regardless of the admin panel (remove it from the variable to enable it). */
  isComingSoon(id: PlatformId): boolean {
    return this.comingSoon.has(id);
  }

  async isPlatformEnabled(id: PlatformId): Promise<boolean> {
    if (this.comingSoon.has(id)) return false;
    return (await this.getRaw(platformKey(id), '1')) !== '0';
  }

  async setPlatformEnabled(id: PlatformId, enabled: boolean): Promise<void> {
    if (!PLATFORM_IDS.includes(id)) throw new Error('unknown platform');
    await this.repo.set(platformKey(id), enabled ? '1' : '0', this.now());
    this.cache?.set(platformKey(id), enabled ? '1' : '0');
  }

  /** Error text shown to users: admin override if present, otherwise the Arabic default. */
  async getErrorOverride(code: ErrorCode): Promise<string | null> {
    const v = await this.getRaw(errorKey(code), '');
    return v === '' ? null : v;
  }

  async setErrorOverride(code: ErrorCode, text: string): Promise<string | null> {
    if (!ERROR_CODES.includes(code)) return 'رمز خطأ غير معروف.';
    const t = text.trim();
    if (t.length === 0) return 'النص فارغ.';
    if ([...t].length > 400) return 'الحد الأقصى 400 حرف.';
    await this.repo.set(errorKey(code), t, this.now());
    this.cache?.set(errorKey(code), t);
    return null;
  }

  /** Internal flags (alert throttling). Not editable from the admin UI. */
  async setInternal(key: string, value: string): Promise<void> {
    await this.repo.set(`_${key}`, value, this.now());
    this.cache?.set(`_${key}`, value);
  }
  getInternal(key: string): Promise<string> {
    return this.getRaw(`_${key}`, '');
  }
}
