import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ALICE, createHarness } from './helpers/harness.ts';

const X_LINK = 'https://x.com/laurahernan276/status/2127763718444548385';
const YT_LINK = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const TT_LINK = 'https://www.tiktok.com/@u/video/7234567890123456789';

async function jobCount(h: Awaited<ReturnType<typeof createHarness>>): Promise<number> {
  return (await h.app().db.first<{ c: number }>('SELECT COUNT(*) AS c FROM downloads'))?.c ?? 0;
}

describe('coming-soon platforms (COMING_SOON_PLATFORMS)', () => {
  it('X and YouTube links get an instant "coming soon" reply, create no job and never reach the resolver', async () => {
    const h = await createHarness({ env: { COMING_SOON_PLATFORMS: 'x, YouTube' } });
    for (const link of [X_LINK, YT_LINK]) {
      h.tg.clear();
      await h.say(ALICE, link);
      assert.ok(h.tg.lastText(ALICE).includes('الخدمة سوف تكون متاحة'), link);
    }
    assert.equal(await jobCount(h), 0);
    assert.equal(h.resolver.calls.length, 0);
  });

  it('other platforms keep working', async () => {
    const h = await createHarness({ env: { COMING_SOON_PLATFORMS: 'x,youtube' } });
    await h.say(ALICE, TT_LINK);
    const job = await h.app().db.first<{ status: string }>('SELECT status FROM downloads ORDER BY id DESC LIMIT 1');
    assert.equal(job?.status, 'READY');
  });

  it('the platform list shows them as switched off', async () => {
    const h = await createHarness({ env: { COMING_SOON_PLATFORMS: 'x,youtube' } });
    await h.say(ALICE, '/start');
    await h.press(ALICE, 'u:pl');
    const t = h.tg.lastText(ALICE);
    assert.ok(t.includes('⏸ X (Twitter)'));
    assert.ok(t.includes('✅ TikTok'));
  });

  it('without the variable nothing is switched off', async () => {
    const h = await createHarness();
    await h.say(ALICE, YT_LINK);
    assert.equal(await jobCount(h), 1);
  });
});
