import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AppError } from '../src/utils/errors.ts';
import { ALICE, createHarness } from './helpers/harness.ts';

const SHORT = 'https://vm.tiktok.com/ZSsyXoK6s/';
const FULL = 'https://www.tiktok.com/@u/video/7234567890123456789';

async function lastJob(h: Awaited<ReturnType<typeof createHarness>>) {
  return h.app().db.first<Record<string, unknown>>('SELECT * FROM downloads ORDER BY id DESC LIMIT 1');
}
const redirect = (to: string): Response => new Response(null, { status: 302, headers: { location: to } });

describe('short links: expansion with a safe fallback to the resolver', () => {
  it('uses the expanded content URL when the platform redirects normally', async () => {
    const h = await createHarness();
    h.fetchHandler.current = () => redirect(`${FULL}?utm=1`);
    await h.say(ALICE, SHORT);
    assert.equal(h.resolver.calls[0]?.url, FULL);
    assert.equal((await lastJob(h))?.['status'], 'READY');
  });

  it('REGRESSION (vm.tiktok.com): a landing/login page instead of a redirect no longer fails with UNSUPPORTED_CONTENT', async () => {
    for (const landing of ['https://www.tiktok.com/', 'https://www.tiktok.com/login?redirect_url=x', 'https://www.tiktok.com/@someone']) {
      const h = await createHarness();
      h.fetchHandler.current = (url) => (url.includes('vm.tiktok.com') ? redirect(landing) : new Response('<html>landing</html>', { status: 200 }));
      await h.say(ALICE, SHORT);
      assert.equal(h.resolver.calls[0]?.url, SHORT, `landing ${landing}: the original short link goes to the resolver`);
      assert.equal((await lastJob(h))?.['status'], 'READY', landing);
    }
  });

  it('a 200 response without any redirect keeps the short link', async () => {
    const h = await createHarness();
    h.fetchHandler.current = () => new Response('<html>blocked</html>', { status: 200 });
    await h.say(ALICE, SHORT);
    assert.equal(h.resolver.calls[0]?.url, SHORT);
    assert.equal((await lastJob(h))?.['status'], 'READY');
  });

  it('a network failure while expanding is not fatal either', async () => {
    const h = await createHarness();
    h.fetchHandler.current = () => { throw new Error('network down'); };
    await h.say(ALICE, SHORT);
    assert.equal(h.resolver.calls[0]?.url, SHORT);
    assert.equal((await lastJob(h))?.['status'], 'READY');
  });

  it('still rejects a redirect to ANOTHER platform and to unsafe/unknown hosts', async () => {
    for (const target of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://evil.example/steal', 'https://169.254.169.254/x']) {
      const h = await createHarness();
      h.fetchHandler.current = () => redirect(target);
      await h.say(ALICE, SHORT);
      assert.equal(h.resolver.calls.length, 0, target);
      assert.equal((await lastJob(h))?.['status'], 'FAILED', target);
    }
  });

  it('other platforms get the same fallback (fb.watch, pin.it)', async () => {
    for (const link of ['https://fb.watch/abcDEF12/', 'https://pin.it/4abcXYZ']) {
      const h = await createHarness();
      h.fetchHandler.current = () => new Response('blocked', { status: 200 });
      await h.say(ALICE, link);
      assert.equal(h.resolver.calls[0]?.url, link);
    }
  });

  it('resolver errors on a short link are still reported normally', async () => {
    const h = await createHarness();
    h.fetchHandler.current = () => new Response('x', { status: 200 });
    h.resolver.fallback = new AppError('RESOLVER_FAILED');
    await h.say(ALICE, SHORT);
    assert.equal((await lastJob(h))?.['error_code'], 'RESOLVER_FAILED');
  });
});
