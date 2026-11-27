import type { App } from '../app.ts';
import type { UserRow } from '../database/repositories/users.repo.ts';
import type { TgUser } from '../telegram/types.ts';

export class UserService {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  async register(from: TgUser): Promise<{ user: UserRow; isNew: boolean }> {
    const res = await this.app.users.upsert(
      { telegramId: from.id, username: from.username ?? null, firstName: from.first_name ?? null },
      this.app.now(),
    );
    if (res.isNew) await this.app.logger.info('user.registered', { telegramId: from.id });
    return res;
  }

  /** Bans/unbans a user. The owner and staff members cannot be banned. */
  async setBanned(userId: number, banned: boolean, reason: string | null): Promise<'ok' | 'not_found' | 'protected'> {
    const user = await this.app.users.getById(userId);
    if (!user) return 'not_found';
    if (banned && (await this.app.rbac.roleOf(user.telegram_id))) return 'protected';
    await this.app.users.setBanned(userId, banned, reason);
    return 'ok';
  }
}
