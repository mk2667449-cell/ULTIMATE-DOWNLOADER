import { App } from './app.ts';
import type { AppOverrides } from './app.ts';
import type { Env } from './env.ts';

const DAY = 86400;

/**
 * Cron entry (every minute):
 *  - every run   : continue running broadcasts, recover stalled jobs, expire old cards
 *  - every 15 min: purge caches, processed updates, rate limits, stale admin state
 *  - every hour  : re-check bot permissions in the forced-subscription channels
 */
export async function runScheduled(env: Env, ctx: ExecutionContext | undefined, scheduledTimeMs: number, overrides?: AppOverrides): Promise<void> {
  const app = new App(env, ctx, overrides);
  const minute = new Date(scheduledTimeMs).getUTCMinutes();
  const now = app.now();

  const safe = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      await app.logger.error('cron.task.failed', { task: name, error: e instanceof Error ? e : String(e) });
    }
  };

  await safe('broadcast.pump', () => app.broadcast.pumpAll(20_000));
  await safe('jobs.recover', () => app.download.recoverStuck());
  await safe('jobs.expire', () => app.download.expireJobs());

  // Keep free-tier resolver hosts awake (Render sleeps after periods without traffic).
  if (minute % 10 === 0) await safe('resolver.keepalive', () => app.engine.wakeResolver());

  if (minute % 15 === 0) {
    await safe('cleanup', async () => {
      await app.cache.purge(now);
      await app.pending.purge(now);
      await app.updates.purge(now - 2 * DAY);
      await app.rateLimits.purge(now - DAY);
      await app.adminState.purge(now - DAY);
      await app.logs.purgeOlderThan(now - 30 * DAY);
    });
  }
  if (minute === 0) {
    await safe('channels.health', async () => {
      if (!(await app.subscription.isEnabled())) return;
      for (const c of await app.channels.list(true)) {
        const r = await app.subscription.probe(c);
        if (!r.ok) {
          await app.notifyOwner(
            `channel-${c.id}`,
            `⚠️ <b>تنبيه</b>\n\nالبوت لا يملك صلاحية كافية في القناة «${c.title.replace(/[<>&]/g, '')}».\nالسبب: ${(r.error ?? '').replace(/[<>&]/g, '')}`,
          );
        }
      }
    });
  }
  await app.settle();
}
