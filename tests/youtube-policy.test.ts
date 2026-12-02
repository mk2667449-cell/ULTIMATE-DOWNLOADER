import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ALICE, createHarness } from './helpers/harness.ts';

describe('YouTube legal policy', () => {
  it('rejects standard, short, and Shorts links before creating jobs or contacting the resolver', async () => {
    const h = await createHarness();
    const links = [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    ];

    for (const link of links) {
      await h.say(ALICE, link);
      const warning = h.tg.lastText(ALICE);
      assert.ok(warning.includes('تنزيل YouTube غير متاح'), link);
      assert.ok(warning.includes('حقوق النشر'), link);
    }

    const jobs = await h.app().db.first<{ count: number }>('SELECT COUNT(*) AS count FROM downloads');
    assert.equal(jobs?.count ?? 0, 0);
    assert.equal(h.resolver.calls.length, 0);
  });
});
