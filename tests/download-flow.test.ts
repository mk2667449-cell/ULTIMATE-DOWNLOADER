import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AppError } from '../src/utils/errors.ts';
import type { RawFormat } from '../src/downloader/types.ts';
import { ALICE, BOB, buttonTexts, callbacksOf, createHarness } from './helpers/harness.ts';
import type { Harness } from './helpers/harness.ts';
import { okResult } from './helpers/fake-resolver.ts';

const LINK = 'https://www.tiktok.com/@u/video/7234567890123456789';

async function lastJob(h: Harness) {
  return h.app().db.first<Record<string, unknown>>('SELECT * FROM downloads ORDER BY id DESC LIMIT 1');
}
async function jobCount(h: Harness): Promise<number> {
  return (await h.app().db.first<{ c: number }>('SELECT COUNT(*) AS c FROM downloads'))?.c ?? 0;
}
/** The callback_data of the card shown to ALICE for a given action. */
function cardCb(h: Harness, userId: number, suffix: string): string {
  const all = h.tg.log.filter((e) => e.chatId === userId).flatMap((e) => callbacksOf(e.keyboard));
  const found = all.filter((c) => c.startsWith('d:') && c.endsWith(suffix)).pop();
  assert.ok(found, `no card button ending with ${suffix}; have: ${all.join(', ')}`);
  return found;
}
function cardKeyboardTexts(h: Harness, userId: number): string[] {
  for (let i = h.tg.log.length - 1; i >= 0; i--) {
    const e = h.tg.log[i];
    if (e && e.chatId === userId && callbacksOf(e.keyboard).some((c) => c.startsWith('d:'))) return buttonTexts(e.keyboard);
  }
  return [];
}

describe('link -> analysis -> card', () => {
  it('shows a status message, then the info card with title, platform, type, duration and thumbnail', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    assert.ok(h.tg.of('message', ALICE).some((m) => m.text?.includes('جاري تحليل الرابط')), 'immediate status message');
    const photo = h.tg.of('photo', ALICE)[0];
    assert.ok(photo, 'card with thumbnail');
    assert.equal(photo.media, 'https://cdn.example.com/thumb.jpg');
    const caption = photo.text ?? '';
    for (const part of ['Funny cat video', 'TikTok', 'فيديو', '1:23', 'catlover']) assert.ok(caption.includes(part), `card is missing "${part}"`);
    assert.equal(h.tg.of('delete', ALICE).length >= 1, true, 'the temporary status message is removed');
    const job = await lastJob(h);
    assert.equal(job?.['status'], 'READY');
    assert.equal(job?.['platform'], 'tiktok');
    assert.equal(job?.['media_type'], 'video');
  });

  it('falls back to a text card (edited in place) when there is no thumbnail', async () => {
    const h = await createHarness();
    h.resolver.fallback = okResult({ thumbnail: undefined as never });
    await h.say(ALICE, LINK);
    assert.equal(h.tg.of('photo', ALICE).length, 0);
    const edit = h.tg.of('edit', ALICE).pop();
    assert.ok(edit?.text?.includes('Funny cat video'));
    assert.ok(callbacksOf(edit?.keyboard).some((c) => c.endsWith(':v')));
  });

  it('falls back to a text card when Telegram cannot fetch the thumbnail', async () => {
    const h = await createHarness();
    const original = h.tg.sendPhoto.bind(h.tg);
    h.tg.sendPhoto = async () => {
      throw new Error('thumbnail rejected');
    };
    void original;
    await h.say(ALICE, LINK);
    assert.ok(h.tg.of('edit', ALICE).some((e) => e.text?.includes('Funny cat video')));
  });

  it('offers exactly the qualities that exist: best + the other real heights, audio and info', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const texts = cardKeyboardTexts(h, ALICE);
    assert.ok(texts.includes('🎬 تحميل الفيديو بجودة عالية'));
    assert.ok(texts.some((t) => t.startsWith('720p')));
    assert.ok(texts.some((t) => t.startsWith('480p')));
    assert.ok(!texts.some((t) => t.startsWith('360p')), 'a quality that does not exist must not be offered');
    assert.ok(!texts.some((t) => t.startsWith('1080p')), 'the best quality is the main button');
    assert.ok(texts.some((t) => t.startsWith('🎵 تحميل كمقطع صوتي')));
    assert.ok(texts.includes('ℹ️ معلومات المحتوى'));
    assert.ok(!texts.some((t) => t.includes('الصور')), 'no images button for a video');
  });

  it('hides the audio button when no audio is available and shows the images button for albums', async () => {
    const h = await createHarness();
    h.resolver.fallback = okResult({
      formats: [
        { kind: 'video', url: 'https://cdn.example.com/v.mp4', height: 720 },
        ...[1, 2, 3].map((i): RawFormat => ({ kind: 'image', url: `https://cdn.example.com/${i}.jpg` })),
      ],
    });
    await h.say(ALICE, LINK);
    const texts = cardKeyboardTexts(h, ALICE);
    assert.ok(!texts.some((t) => t.includes('صوتي')));
    assert.ok(texts.includes('🖼 تنزيل الصور (3)'));
  });

  it('an image-only post has no video or audio buttons', async () => {
    const h = await createHarness();
    h.resolver.fallback = okResult({ formats: [{ kind: 'image', url: 'https://cdn.example.com/1.jpg' }] });
    await h.say(ALICE, 'https://www.instagram.com/p/Cabc123XYZ/');
    const texts = cardKeyboardTexts(h, ALICE);
    assert.deepEqual(texts.filter((t) => t.includes('🎬') || t.includes('🎵')), []);
    assert.ok(texts.includes('🖼 تنزيل الصور (1)'));
  });

  it('sanitizes the stored URL (no tracking parameters or tokens)', async () => {
    const h = await createHarness();
    await h.say(ALICE, `${LINK}?_t=SECRETTOKEN&is_from_webapp=1#frag`);
    const job = await lastJob(h);
    assert.equal(job?.['source_url'], LINK);
  });

  it('expands short links before resolving', async () => {
    const h = await createHarness();
    h.fetchHandler.current = (url) =>
      url.includes('vm.tiktok.com') ? new Response(null, { status: 302, headers: { location: `${LINK}?utm=x` } }) : new Response('x');
    await h.say(ALICE, 'https://vm.tiktok.com/ZMabc123/');
    assert.equal(h.resolver.calls[0]?.url, LINK);
    assert.equal((await lastJob(h))?.['status'], 'READY');
  });
});

describe('delivery', () => {
  it('video: best quality, signature caption, job COMPLETED with file size', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    h.tg.clear();
    await h.press(ALICE, data);
    const video = h.tg.of('video', ALICE)[0];
    assert.ok(video, 'video sent');
    assert.equal(video.media, 'https://cdn.example.com/v1080.mp4');
    const caption = video.text ?? '';
    assert.ok(caption.includes('ULTIMATE DOWNLOADER'));
    assert.ok(caption.includes('تمت المعالجة بنجاح.'));
    assert.ok(caption.includes('Developer: SALEH AL-KHULAIFI — صالح الخليفي'));
    assert.equal(video.opts?.parseMode, 'HTML');
    const job = await lastJob(h);
    assert.equal(job?.['status'], 'COMPLETED');
    assert.equal(job?.['file_size'], 12_000_000);
    assert.ok((job?.['completed_at'] as number) > 0);
    assert.ok(h.tg.of('delete', ALICE).length >= 1, 'temporary "sending" message removed');
  });


  it('X videos are downloaded through the resolver proxy instead of passing the raw stream URL to Telegram', async () => {
    const h = await createHarness();
    const xLink = 'https://x.com/laurahernan276/status/2127763718444548385/video/1';
    let proxyCall: { sourceUrl: string; formatId: string; maxBytes: number } | undefined;
    h.resolver.downloadMedia = async (sourceUrl, formatId, maxBytes) => {
      proxyCall = { sourceUrl, formatId, maxBytes };
      return new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], { type: 'video/mp4' });
    };
    h.resolver.fallback = okResult({
      formats: [{ id: 'v1080', kind: 'video', url: 'https://cdn.example.com/x-stream.m3u8', height: 1080, ext: 'm3u8' }],
    });
    await h.say(ALICE, xLink);
    await h.press(ALICE, cardCb(h, ALICE, ':v'));
    const video = h.tg.of('video', ALICE)[0];
    assert.ok(video && typeof video.media === 'object', 'X video is uploaded as normalized bytes');
    assert.equal(proxyCall?.sourceUrl, 'https://x.com/laurahernan276/status/2127763718444548385');
    assert.equal(proxyCall?.formatId, 'v1080');
    assert.ok((video.media as { filename: string }).filename.endsWith('.mp4'));
    assert.equal((await lastJob(h))?.['status'], 'COMPLETED');
  });

  it('selects a specific quality', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':q:720');
    await h.press(ALICE, data);
    assert.equal(h.tg.of('video', ALICE)[0]?.media, 'https://cdn.example.com/v720.mp4');
  });

  it('audio: sends the audio track with the signature', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    await h.press(ALICE, cardCb(h, ALICE, ':a'));
    const audio = h.tg.of('audio', ALICE)[0];
    assert.equal(audio?.media, 'https://cdn.example.com/a1.mp3');
    assert.ok(audio?.text?.includes('Developer: SALEH AL-KHULAIFI'));
    assert.equal(audio?.opts?.title, 'Funny cat video');
  });

  it('images: sends albums in groups of 10 (24 images -> 3 groups) with one caption', async () => {
    const h = await createHarness();
    h.resolver.fallback = okResult({ formats: Array.from({ length: 24 }, (_, i): RawFormat => ({ kind: 'image', url: `https://cdn.example.com/${i}.jpg` })) });
    await h.say(ALICE, LINK);
    await h.press(ALICE, cardCb(h, ALICE, ':i'));
    const groups = h.tg.of('mediaGroup', ALICE);
    assert.deepEqual(groups.map((g) => g.mediaUrls?.length), [10, 10, 4]);
    assert.ok(groups[0]?.text?.includes('تمت المعالجة بنجاح'));
    assert.equal(groups[1]?.text, undefined);
    assert.equal((await lastJob(h))?.['status'], 'COMPLETED');
  });

  it('single image is sent as a photo', async () => {
    const h = await createHarness();
    h.resolver.fallback = okResult({ formats: [{ kind: 'image', url: 'https://cdn.example.com/1.jpg' }] });
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':i');
    h.tg.clear();
    await h.press(ALICE, data);
    assert.ok(h.tg.of('photo', ALICE).some((p) => p.media === 'https://cdn.example.com/1.jpg'));
  });

  it('falls back to a Worker upload when Telegram cannot fetch the URL', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    h.tg.failUrlMedia = true;
    h.fetchHandler.current = () => new Response(new Uint8Array(2048), { headers: { 'content-type': 'video/mp4' } });
    await h.press(ALICE, cardCb(h, ALICE, ':v'));
    const video = h.tg.of('video', ALICE)[0];
    assert.ok(video && typeof video.media === 'object', 'uploaded as a file');
    assert.equal((video.media as { size: number }).size, 2048);
    assert.ok((video.media as { filename: string }).filename.endsWith('.mp4'));
    assert.equal((await lastJob(h))?.['status'], 'COMPLETED');
    assert.equal((await lastJob(h))?.['file_size'], 2048);
  });

  it('files above Telegram\'s 20 MB URL limit are uploaded directly (no URL attempt)', async () => {
    const h = await createHarness();
    h.resolver.fallback = okResult({ formats: [{ kind: 'video', url: 'https://cdn.example.com/big.mp4', height: 720, size: 25 * 1024 * 1024 }] });
    await h.say(ALICE, LINK);
    h.fetchHandler.current = () => new Response(new Uint8Array(4096));
    await h.press(ALICE, cardCb(h, ALICE, ':v'));
    const videos = h.tg.of('video', ALICE);
    assert.equal(videos.length, 1);
    assert.equal(typeof videos[0]?.media, 'object');
  });

  it('files above the configured maximum are not sent: the user gets a direct link instead', async () => {
    const h = await createHarness();
    h.resolver.fallback = okResult({ formats: [{ kind: 'video', url: 'https://cdn.example.com/huge.mp4', height: 1080, size: 200 * 1024 * 1024 }] });
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    h.tg.clear();
    await h.press(ALICE, data);
    assert.equal(h.tg.of('video', ALICE).length, 0);
    const msg = h.tg.of('message', ALICE).find((m) => m.text?.includes('أكبر من الحد المسموح'));
    assert.ok(msg, 'size error explained');
    assert.equal(msg.keyboard?.inline_keyboard[0]?.[0]?.url, 'https://cdn.example.com/huge.mp4');
    const job = await lastJob(h);
    assert.equal(job?.['status'], 'FAILED');
    assert.equal(job?.['error_code'], 'FILE_TOO_LARGE');
  });

  it('a stream that turns out larger than the limit is aborted', async () => {
    const h = await createHarness();
    await h.app().settings.set('max_file_mb', '1');
    h.resolver.fallback = okResult({ formats: [{ kind: 'video', url: 'https://cdn.example.com/lying.mp4', height: 720 }] });
    await h.say(ALICE, LINK);
    h.tg.failUrlMedia = true;
    h.fetchHandler.current = () =>
      new Response(new ReadableStream<Uint8Array>({ pull: (c) => void c.enqueue(new Uint8Array(512 * 1024)) }));
    await h.press(ALICE, cardCb(h, ALICE, ':v'));
    assert.equal((await lastJob(h))?.['error_code'], 'FILE_TOO_LARGE');
  });

  it('reports a clear error when both URL send and upload fail, and the card can be used again', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    h.tg.failUrlMedia = true;
    h.tg.failUploads = true;
    h.fetchHandler.current = () => new Response(new Uint8Array(100));
    await h.press(ALICE, data);
    assert.ok(h.tg.lastText(ALICE).includes('تعذّر إرسال الملف'));
    assert.equal((await lastJob(h))?.['status'], 'FAILED');
    // retry after the platform recovers
    h.tg.failUrlMedia = false;
    h.tg.failUploads = false;
    await h.press(ALICE, data);
    assert.equal((await lastJob(h))?.['status'], 'COMPLETED');
  });

  it('a user who blocked the bot does not trigger the upload fallback', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    const { TelegramApiError } = await import('../src/telegram/api.ts');
    h.tg.onSend = (_chat, kind) => {
      if (kind === 'video') throw new TelegramApiError('sendVideo', 403, 'Forbidden: bot was blocked by the user');
    };
    let fetched = 0;
    h.fetchHandler.current = () => {
      fetched++;
      return new Response(new Uint8Array(10));
    };
    await h.press(ALICE, data);
    assert.equal(fetched, 0);
    assert.equal((await lastJob(h))?.['status'], 'FAILED');
  });

  it('video then audio from the same card both work within the TTL', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    await h.press(ALICE, cardCb(h, ALICE, ':v'));
    await h.press(ALICE, cardCb(h, ALICE, ':a'));
    assert.equal(h.tg.of('video', ALICE).length, 1);
    assert.equal(h.tg.of('audio', ALICE).length, 1);
  });

  it('info button shows the available media; close button removes the card', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const infoCb = cardCb(h, ALICE, ':n');
    const closeCb = cardCb(h, ALICE, ':x');
    await h.press(ALICE, infoCb);
    const info = h.tg.lastText(ALICE);
    assert.ok(info.includes('معلومات المحتوى'));
    assert.ok(info.includes('1080p') && info.includes('720p') && info.includes('480p'));
    h.tg.clear();
    await h.press(ALICE, closeCb, 777);
    assert.deepEqual(h.tg.of('delete', ALICE).map((d) => d.messageId), [777]);
  });

  it('uses the developer name configured by the owner', async () => {
    const h = await createHarness();
    await h.app().settings.set('developer_name', 'NEW DEV');
    await h.say(ALICE, LINK);
    await h.press(ALICE, cardCb(h, ALICE, ':v'));
    assert.ok(h.tg.of('video', ALICE)[0]?.text?.includes('Developer: NEW DEV'));
  });
});

describe('callback security', () => {
  it('a user cannot operate another user\'s job (forged callback data)', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    await h.say(BOB, '/start');
    h.tg.clear();
    await h.press(BOB, data);
    assert.equal(h.lastAnswer()?.alert, true);
    assert.equal(h.tg.of('video').length, 0);
    assert.equal((await lastJob(h))?.['status'], 'READY');
  });

  it('rejects malformed, unknown and out-of-range callbacks without crashing', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const id = (await lastJob(h))?.['id'];
    for (const bad of ['d:abc:v', `d:${id}:zzz`, 'd:999999:v', `d:${id}:q:abc`, `d:${id}:q:144`, 'd::', 'd:-1:v', 'x:1:2', 'u:nope', 'a:nope', '']) {
      h.tg.clear();
      await h.press(ALICE, bad);
      assert.equal(h.tg.of('video').length + h.tg.of('audio').length, 0, bad);
    }
    assert.equal((await lastJob(h))?.['status'], 'READY');
  });

  it('expired jobs cannot be used; the cron marks old READY jobs as EXPIRED', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    h.advance(31 * 60);
    h.tg.clear();
    await h.press(ALICE, data);
    assert.equal(h.lastAnswer()?.alert, true);
    assert.ok(h.lastAnswer()?.text?.includes('انتهت صلاحية'));
    assert.equal(h.tg.of('video').length, 0);
    assert.equal(await h.app().download.expireJobs(), 1);
    assert.equal((await lastJob(h))?.['status'], 'EXPIRED');
  });

  it('respects the job lifetime configured in settings', async () => {
    const h = await createHarness();
    await h.app().settings.set('job_ttl_minutes', '5');
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    h.advance(6 * 60);
    await h.press(ALICE, data);
    assert.equal(h.tg.of('video').length, 0);
  });

  it('a job that is currently sending cannot be started twice', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const data = cardCb(h, ALICE, ':v');
    await h.app().db.run("UPDATE downloads SET status = 'SENDING'");
    await h.press(ALICE, data);
    assert.equal(h.tg.of('video').length, 0);
    assert.ok(h.lastAnswer()?.text?.includes('قيد الإرسال'));
  });
});

describe('errors and limits', () => {
  it('unsupported platform / content / invalid links get clear Arabic messages and create no job', async () => {
    const h = await createHarness();
    const cases: [string, string][] = [
      ['https://example.com/video/1', 'غير مدعومة'],
      ['https://www.instagram.com/someone/', 'غير مدعوم'],
      ['https://localhost/x', 'غير مسموح'],
      ['http://127.0.0.1:8080/x', 'غير مسموح'],
    ];
    for (const [link, expected] of cases) {
      await h.say(ALICE, link);
      assert.ok(h.tg.lastText(ALICE).includes(expected), `${link} -> ${h.tg.lastText(ALICE)}`);
    }
    assert.equal(await jobCount(h), 0);
    assert.equal(h.resolver.calls.length, 0);
  });

  const failureCases: [string, Error | { ok: false; error: string }, string, string][] = [
    ['resolver timeout', new AppError('RESOLVER_TIMEOUT'), 'RESOLVER_TIMEOUT', 'استغرق التحليل'],
    ['resolver failure', new AppError('RESOLVER_FAILED'), 'RESOLVER_FAILED', 'تعذّر تحليل'],
    ['busy provider', new AppError('RESOLVER_BUSY'), 'RESOLVER_BUSY', 'مشغولة'],
    ['private content', { ok: false, error: 'private' }, 'CONTENT_PRIVATE', 'خاص'],
    ['login required', { ok: false, error: 'login_required' }, 'CONTENT_PRIVATE', 'خاص'],
    ['removed content', { ok: false, error: 'not_found' }, 'CONTENT_UNAVAILABLE', 'غير متاح'],
    ['no media', { ok: false, error: 'no_media' }, 'NO_MEDIA', 'لم يتم العثور'],
    ['unexpected crash', new Error('boom'), 'INTERNAL', 'خطأ غير متوقع'],
  ];
  for (const [name, failure, code, text] of failureCases) {
    it(`provider error: ${name} -> job FAILED (${code}) with an Arabic explanation in place of the status message`, async () => {
      const h = await createHarness();
      h.resolver.fallback = failure;
      await h.say(ALICE, LINK);
      const job = await lastJob(h);
      assert.equal(job?.['status'], 'FAILED');
      assert.equal(job?.['error_code'], code);
      assert.ok(h.tg.of('edit', ALICE).some((e) => e.text?.includes(text)), `expected "${text}" in ${h.tg.texts(ALICE).join(' | ')}`);
      assert.equal(h.tg.of('video', ALICE).length + h.tg.of('photo', ALICE).length, 0);
    });
  }

  it('an unconfigured resolver is reported honestly', async () => {
    const h = await createHarness();
    h.resolver.configured = false;
    await h.say(ALICE, LINK);
    assert.equal((await lastJob(h))?.['error_code'], 'RESOLVER_NOT_CONFIGURED');
    assert.ok(h.tg.texts(ALICE).join().includes('خدمة التنزيل غير مفعّلة'));
  });

  it('disabled platforms are refused with a clear message', async () => {
    const h = await createHarness();
    await h.app().settings.setPlatformEnabled('tiktok', false);
    await h.say(ALICE, LINK);
    assert.equal((await lastJob(h))?.['error_code'], 'PLATFORM_DISABLED');
    assert.equal(h.resolver.calls.length, 0);
    const beforeYoutube = await jobCount(h);
    await h.say(ALICE, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(await jobCount(h), beforeYoutube);
    assert.ok(h.tg.lastText(ALICE).includes('تنزيل YouTube غير متاح'));
    assert.equal(h.resolver.calls.length, 0);
  });

  it('error messages overridden by the owner are used (and HTML-escaped)', async () => {
    const h = await createHarness();
    await h.app().settings.setErrorOverride('RESOLVER_FAILED', 'عذرًا <b>لم ينجح</b> & حاول لاحقًا');
    h.resolver.fallback = new AppError('RESOLVER_FAILED');
    await h.say(ALICE, LINK);
    const t = h.tg.of('edit', ALICE).pop()?.text ?? '';
    assert.ok(t.includes('عذرًا &lt;b&gt;لم ينجح&lt;/b&gt; &amp; حاول لاحقًا'));
  });

  it('identical in-flight requests are rejected as duplicates', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    await h.say(ALICE, `${LINK}?utm_source=share`);
    assert.equal(await jobCount(h), 1);
    assert.ok(h.tg.lastText(ALICE).includes('قيد المعالجة'));
    await h.say(BOB, LINK);
    assert.equal(await jobCount(h), 2, 'another user may request the same link');
  });

  it('enforces the hourly request limit and tells the user when to retry', async () => {
    const h = await createHarness();
    await h.app().settings.set('max_requests_per_hour', '2');
    await h.say(ALICE, 'https://www.tiktok.com/@u/video/1111111111111111111');
    await h.say(ALICE, 'https://www.tiktok.com/@u/video/2222222222222222222');
    await h.say(ALICE, 'https://www.tiktok.com/@u/video/3333333333333333333');
    assert.equal(await jobCount(h), 2);
    assert.ok(h.tg.lastText(ALICE).includes('الحد الأقصى للطلبات'));
    assert.match(h.tg.lastText(ALICE), /بعد \d+ دقيقة/);
    h.advance(3601);
    await h.say(ALICE, 'https://www.tiktok.com/@u/video/4444444444444444444');
    assert.equal(await jobCount(h), 3);
  });

  it('limits concurrent running jobs per user', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const u = (await h.user(ALICE))!;
    for (let i = 0; i < 2; i++) {
      await h.app().downloads.create({ userId: u.id, chatId: ALICE, sourceUrl: `https://x.example.com/${i}`, dedupeKey: `k${i}` }, h.clock.now, h.clock.now + 600);
    }
    await h.say(ALICE, LINK);
    assert.ok(h.tg.lastText(ALICE).includes('قيد المعالجة الآن'));
    assert.equal(await jobCount(h), 2);
  });
});

describe('recovery of interrupted jobs (nothing is lost on restart)', () => {
  it('re-runs an analysis that stalled and shows the card', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const u = (await h.user(ALICE))!;
    const app = h.app();
    const id = (await app.downloads.create({ userId: u.id, chatId: ALICE, sourceUrl: LINK, dedupeKey: 'stalled', platform: 'tiktok' }, h.clock.now, h.clock.now + 1800)) as number;
    await app.downloads.transition(id, ['RECEIVED'], 'PROCESSING', h.clock.now);
    h.advance(200);
    const recovery = h.app();
    const r = await recovery.download.recoverStuck();
    await recovery.settle();
    assert.equal(r.retried, 1);
    assert.equal((await h.app().downloads.get(id))?.status, 'READY');
    assert.ok(h.tg.log.some((e) => callbacksOf(e.keyboard).some((c) => c === `d:${id}:v`)), 'card delivered after recovery');
  });

  it('fails jobs that keep stalling and tells the user', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const u = (await h.user(ALICE))!;
    const app = h.app();
    const id = (await app.downloads.create({ userId: u.id, chatId: ALICE, sourceUrl: LINK, dedupeKey: 'stalled2' }, h.clock.now, h.clock.now + 1800)) as number;
    await app.db.run("UPDATE downloads SET status = 'PROCESSING', attempts = 3 WHERE id = ?", id);
    h.advance(200);
    const a2 = h.app();
    const r = await a2.download.recoverStuck();
    await a2.settle();
    assert.equal(r.failed, 1);
    const job = await h.app().downloads.get(id);
    assert.equal(job?.status, 'FAILED');
    assert.equal(job?.error_code, 'INTERRUPTED');
    assert.ok(h.tg.lastText(ALICE).includes('توقفت المعالجة'));
  });

  it('keeps X sends alive for 11 minutes while preserving the 300-second window for TikTok', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const tiktok = await lastJob(h);
    assert.ok(tiktok?.['id']);
    const user = (await h.user(ALICE))!;
    const xId = await h.app().downloads.create(
      { userId: user.id, chatId: ALICE, sourceUrl: 'https://x.com/user/status/1234567890123456789', dedupeKey: 'x-stalled', platform: 'x' },
      h.clock.now,
      h.clock.now + 1800,
    );
    assert.ok(xId);
    await h.app().downloads.transition(tiktok!['id'] as number, ['READY'], 'SENDING', h.clock.now);
    await h.app().downloads.transition(xId, ['RECEIVED'], 'SENDING', h.clock.now);

    h.advance(100);
    const first = h.app();
    assert.equal((await first.download.recoverStuck()).failed, 0);
    assert.equal((await h.app().downloads.get(xId))?.status, 'SENDING');
    assert.equal((await h.app().downloads.get(tiktok!['id'] as number))?.status, 'SENDING');

    h.advance(210);
    const second = h.app();
    assert.equal((await second.download.recoverStuck()).failed, 1);
    assert.equal((await h.app().downloads.get(xId))?.status, 'SENDING');
    assert.equal((await h.app().downloads.get(tiktok!['id'] as number))?.status, 'FAILED');

    h.advance(351);
    const third = h.app();
    assert.equal((await third.download.recoverStuck()).failed, 1);
    assert.equal((await h.app().downloads.get(xId))?.status, 'FAILED');
  });

  it('fails sends that never finished', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    await h.app().db.run("UPDATE downloads SET status = 'SENDING'");
    h.advance(400);
    const a = h.app();
    assert.equal((await a.download.recoverStuck()).failed, 1);
    assert.equal((await lastJob(h))?.['status'], 'FAILED');
  });

  it('recovers X sends after 11 minutes without shortening other platforms’ recovery window', async () => {
    const h = await createHarness();
    await h.say(ALICE, 'https://x.com/laurahernan276/status/2127763718444548385/video/1');
    const xId = (await lastJob(h))?.['id'] as number;
    await h.app().db.run("UPDATE downloads SET status = 'SENDING', updated_at = updated_at - 661 WHERE id = ?", xId);

    await h.say(BOB, LINK);
    const otherId = (await h.app().db.first<{ id: number }>("SELECT id FROM downloads WHERE platform = 'tiktok' ORDER BY id DESC LIMIT 1"))?.id;
    assert.ok(otherId);
    await h.app().db.run("UPDATE downloads SET status = 'SENDING', updated_at = updated_at - 181 WHERE id = ?", otherId);

    const app = h.app();
    const recovered = await app.download.recoverStuck();
    assert.equal(recovered.failed, 1);
    assert.equal((await h.app().downloads.get(xId))?.status, 'FAILED');
    assert.equal((await h.app().downloads.get(otherId))?.status, 'SENDING');
  });

  it('never runs the same analysis twice concurrently (atomic claim)', async () => {
    const h = await createHarness();
    await h.say(ALICE, '/start');
    const u = (await h.user(ALICE))!;
    const id = (await h.app().downloads.create({ userId: u.id, chatId: ALICE, sourceUrl: LINK, dedupeKey: 'race', platform: 'tiktok' }, h.clock.now, h.clock.now + 1800)) as number;
    const a = h.app();
    const b = h.app();
    await Promise.all([a.download.runAnalysis(id), b.download.runAnalysis(id)]);
    assert.equal(h.resolver.calls.length, 1);
  });
});

describe('review fixes: strict callback ids', () => {
  it('"d:1e3:v" and similar non-canonical ids are rejected before any lookup', async () => {
    const h = await createHarness();
    await h.say(ALICE, LINK);
    const id = (await lastJob(h))?.['id'] as number;
    for (const bad of [`d:${id}e0:v`, `d:0${id}x:v`, `d: ${id}:v`, `d:0x${id.toString(16)}:v`]) {
      h.tg.clear();
      await h.press(ALICE, bad);
      assert.equal(h.tg.of('video', ALICE).length, 0, bad);
      assert.equal(h.lastAnswer()?.alert, true, bad);
    }
  });
});

describe('resolver recovery and configuration errors', () => {
  const retryable = (): AppError => new AppError('RESOLVER_FAILED', 'status 502', { retryable: true });

  it('parks a temporary resolver failure and retries it automatically without resending the link', async () => {
    const h = await createHarness();
    h.resolver.fallback = retryable();
    await h.say(ALICE, LINK);
    let job = await lastJob(h);
    assert.equal(job?.['status'], 'RECEIVED');
    assert.equal(job?.['attempts'], 1);
    assert.ok(h.tg.of('edit', ALICE).some((e) => e.text?.includes('تستيقظ')));

    h.resolver.fallback = okResult();
    h.advance(20);
    const app = h.app();
    await app.download.recoverStuck();
    await app.settle();
    job = await lastJob(h);
    assert.equal(job?.['status'], 'READY');
    assert.equal(job?.['attempts'], 2);
  });

  it('does not tell the user that content is deleted when the resolver is misconfigured', async () => {
    const h = await createHarness();
    h.resolver.fallback = new AppError('RESOLVER_MISCONFIGURED');
    await h.say(ALICE, LINK);
    const texts = h.tg.texts(ALICE).join('\n');
    assert.ok(texts.includes('عنوان خدمة التنزيل غير صحيح'));
    assert.ok(!texts.includes('المحتوى غير متاح'));
    assert.equal((await lastJob(h))?.['error_code'], 'RESOLVER_MISCONFIGURED');
  });
});
