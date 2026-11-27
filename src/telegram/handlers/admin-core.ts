import type { App } from '../../app.ts';
import type { AdminStateRow } from '../../database/repositories/admin-state.repo.ts';
import type { Staff } from '../../middleware/authorization.ts';
import { requirePermission } from '../../middleware/authorization.ts';
import type { Permission } from '../../types/index.ts';
import { AppError } from '../../utils/errors.ts';
import type { InlineKeyboard, TgMessage } from '../types.ts';

// Shared types/helpers of the admin panel. Kept free of imports from the admin modules
// so that modules can depend on it without creating import cycles.

export interface Screen {
  text: string;
  keyboard: InlineKeyboard;
}

export interface AdminCtx {
  app: App;
  staff: Staff;
  chatId: number;
  show(screen: Screen): Promise<void>;
  say(text: string, keyboard?: InlineKeyboard): Promise<void>;
  answer(text?: string, alert?: boolean): Promise<void>;
}

export interface AdminModule {
  /** `parts` are the callback segments after the leading `a`. Returns true when handled. */
  callback(ctx: AdminCtx, parts: string[]): Promise<boolean>;
  /** Handles a text/media message while the admin has an active state. Returns true when handled. */
  input?(ctx: AdminCtx, msg: TgMessage, state: AdminStateRow): Promise<boolean>;
}

export function need(ctx: AdminCtx, permission: Permission): void {
  requirePermission(ctx.staff, permission);
}

/** Strict integer parsing for callback segments (rejects 1e3, 0x10, spaces, empty strings). */
export function intArg(value: string | undefined): number {
  if (value === undefined || !/^-?\d{1,15}$/.test(value)) throw new AppError('JOB_NOT_FOUND');
  return Number(value);
}
