import type { App } from '../app.ts';
import type { AdminRow } from '../database/repositories/admins.repo.ts';
import { PERMISSIONS } from '../types/index.ts';
import type { Permission, Role } from '../types/index.ts';
import { AppError } from '../utils/errors.ts';

export const ROLE_LABEL: Record<Role, string> = {
  owner: '👑 المالك',
  admin: '🛡 مدير',
  moderator: '🧰 مشرف',
  support: '🎧 دعم فني',
};

/** Default permission sets per role (RBAC). Only the owner can manage admins. */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS.filter((p) => p !== 'admins.manage'),
  moderator: ['stats.view', 'users.view', 'users.ban', 'users.note', 'logs.view'],
  support: ['stats.view', 'users.view', 'users.note'],
};

export class RbacService {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  isOwner(telegramId: number): boolean {
    const owner = (this.app.env.OWNER_ID ?? '').trim();
    return owner !== '' && String(telegramId) === owner;
  }

  /** The owner is defined ONLY by the OWNER_ID secret; an `owner` row in the table never grants ownership. */
  async roleOf(telegramId: number): Promise<Role | null> {
    if (this.isOwner(telegramId)) return 'owner';
    const row = await this.app.admins.get(telegramId);
    if (!row) return null;
    return row.role === 'owner' ? 'admin' : row.role;
  }

  private extraPermissions(row: AdminRow | null): Permission[] {
    if (!row?.permissions) return [];
    try {
      const parsed: unknown = JSON.parse(row.permissions);
      return Array.isArray(parsed) ? parsed.filter((p): p is Permission => PERMISSIONS.includes(p as Permission)) : [];
    } catch {
      return [];
    }
  }

  async permissionsOf(telegramId: number): Promise<Set<Permission>> {
    const role = await this.roleOf(telegramId);
    if (!role) return new Set();
    const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
    if (role !== 'owner') {
      for (const p of this.extraPermissions(await this.app.admins.get(telegramId))) {
        if (p !== 'admins.manage') set.add(p);
      }
    }
    return set;
  }

  async can(telegramId: number, permission: Permission): Promise<boolean> {
    return (await this.permissionsOf(telegramId)).has(permission);
  }

  async assertCan(telegramId: number, permission: Permission): Promise<void> {
    if (!(await this.can(telegramId, permission))) throw new AppError('FORBIDDEN', `missing ${permission}`);
  }

  async addAdmin(actorId: number, targetId: number, role: Role): Promise<void> {
    await this.assertCan(actorId, 'admins.manage');
    if (role === 'owner') throw new AppError('FORBIDDEN', 'owner role cannot be assigned');
    if (this.isOwner(targetId)) throw new AppError('FORBIDDEN', 'target is the owner');
    await this.app.admins.upsert(targetId, role, actorId, this.app.now());
  }

  async removeAdmin(actorId: number, targetId: number): Promise<boolean> {
    await this.assertCan(actorId, 'admins.manage');
    if (this.isOwner(targetId)) throw new AppError('FORBIDDEN', 'cannot remove the owner');
    return this.app.admins.remove(targetId);
  }
}
