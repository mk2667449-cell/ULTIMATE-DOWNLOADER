import type { App } from '../app.ts';
import type { Permission, Role } from '../types/index.ts';
import { AppError } from '../utils/errors.ts';

export interface Staff {
  telegramId: number;
  role: Role;
  permissions: Set<Permission>;
}

/** Resolves the staff identity of a Telegram user (null = regular user). Checked on EVERY admin action. */
export async function resolveStaff(app: App, telegramId: number): Promise<Staff | null> {
  const role = await app.rbac.roleOf(telegramId);
  if (!role) return null;
  return { telegramId, role, permissions: await app.rbac.permissionsOf(telegramId) };
}

export function requirePermission(staff: Staff, permission: Permission): void {
  if (!staff.permissions.has(permission)) throw new AppError('FORBIDDEN', `missing ${permission}`);
}
