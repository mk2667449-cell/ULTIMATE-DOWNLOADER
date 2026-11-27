import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SETTING_DEFS, SettingsService, SETTING_KEYS } from '../src/config/settings.ts';
import { SettingsRepo } from '../src/database/repositories/settings.repo.ts';
import { Db } from '../src/database/client.ts';
import { DEFAULT_ERROR_MESSAGES, interpolate, renderWelcome } from '../src/i18n/ar.ts';
import { parseCommand } from '../src/telegram/handlers/messages.ts';
import { ERROR_CODES, AppError, toAppError } from '../src/utils/errors.ts';
import { escapeHtml, formatBytes, formatDuration, truncate } from '../src/utils/html.ts';
import { chunk, isHttpsUrl, parseIntStrict, parseTelegramId } from '../src/utils/validation.ts';
import { createTestDb } from './helpers/d1-mock.ts';

describe('formatting helpers', () => {
  it('formatBytes / formatDuration / truncate / escapeHtml', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(12_000_000), '11.4 MB');
    assert.equal(formatBytes(undefined), '—');
    assert.equal(formatBytes(-1), '—');
    assert.equal(formatDuration(83), '1:23');
    assert.equal(formatDuration(3725), '1:02:05');
    assert.equal(formatDuration(null), '—');
    assert.equal(truncate('abcdef', 4), 'abc…');
    assert.equal(truncate('abc', 4), 'abc');
    assert.equal(truncate('مرحبا بالعالم', 6), 'مرحبا…');
    assert.equal(escapeHtml('<a href="x">&</a>'), '&lt;a href="x"&gt;&amp;&lt;/a&gt;');
  });
  it('validation helpers', () => {
    assert.equal(parseIntStrict('42', 0, 100), 42);
    assert.equal(parseIntStrict('101', 0, 100), null);
    assert.equal(parseIntStrict('4.2', 0, 100), null);
    assert.equal(parseIntStrict('1e3', 0, 5000), null);
    assert.equal(parseTelegramId('-1001234567890'), -1001234567890);
    assert.equal(parseTelegramId('abc'), null);
    assert.equal(isHttpsUrl('https://t.me/x'), true);
    assert.equal(isHttpsUrl('http://t.me/x'), false);
    assert.equal(isHttpsUrl('https://user:pw@t.me/x'), false);
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  });
  it('parseCommand', () => {
    assert.equal(parseCommand('/start'), 'start');
    assert.equal(parseCommand('/start@my_bot payload'), 'start');
    assert.equal(parseCommand('/ADMIN'), 'admin');
    assert.equal(parseCommand('hello /start'), undefined);
    assert.equal(parseCommand('https://x.com/a'), undefined);
  });
});

describe('Arabic messages', () => {
  it('every error code has a non-empty Arabic default', () => {
    for (const code of ERROR_CODES) {
      assert.match(DEFAULT_ERROR_MESSAGES[code], /[\u0600-\u06FF]/, code);
    }
    assert.equal(Object.keys(DEFAULT_ERROR_MESSAGES).length, ERROR_CODES.length);
  });
  it('interpolates parameters and leaves unknown placeholders', () => {
    assert.equal(interpolate('بعد {minutes} دقيقة', { minutes: 5 }), 'بعد 5 دقيقة');
    assert.equal(interpolate('{x}', {}), '{x}');
  });
  it('renders the welcome with a bold first line and escaped body', () => {
    assert.equal(renderWelcome('عنوان\nنص <x> {developer}', { developer: 'D&D' }), '<b>عنوان</b>\nنص &lt;x&gt; D&amp;D');
  });
  it('AppError helpers', () => {
    assert.equal(toAppError(new Error('x')).code, 'INTERNAL');
    assert.equal(toAppError(new AppError('NO_MEDIA')).code, 'NO_MEDIA');
    assert.equal(toAppError('str').message, 'str');
  });
});

describe('SettingsService validation', () => {
  const make = () => {
    const db = new Db(createTestDb());
    return new SettingsService(new SettingsRepo(db), () => 1000);
  };
  it('returns defaults, stores valid values and rejects invalid ones', async () => {
    const s = make();
    for (const key of SETTING_KEYS) assert.equal(await s.get(key), SETTING_DEFS[key].default);
    assert.equal(await s.set('max_file_mb', '25'), null);
    assert.equal(await s.getInt('max_file_mb'), 25);
    assert.ok(await s.set('max_file_mb', '51'));
    assert.ok(await s.set('max_file_mb', '0'));
    assert.ok(await s.set('max_file_mb', '12abc'));
    assert.equal(await s.getInt('max_file_mb'), 25);
    assert.ok(await s.set('maintenance_mode', 'maybe'));
    assert.equal(await s.set('maintenance_mode', 'on'), null);
    assert.equal(await s.getBool('maintenance_mode'), true);
    assert.ok(await s.set('developer_name', ''));
    assert.ok(await s.set('developer_name', 'x'.repeat(81)));
    assert.ok(await s.set('support_url', 'http://t.me/x'));
    assert.equal(await s.set('support_url', ''), null);
  });
  it('error overrides: validation, storage and reset', async () => {
    const s = make();
    assert.ok(await s.setErrorOverride('NO_MEDIA', '   '));
    assert.ok(await s.setErrorOverride('NO_MEDIA', 'x'.repeat(401)));
    assert.equal(await s.setErrorOverride('NO_MEDIA', 'مخصص'), null);
    assert.equal(await s.getErrorOverride('NO_MEDIA'), 'مخصص');
    await s.reset('err.NO_MEDIA');
    assert.equal(await s.getErrorOverride('NO_MEDIA'), null);
  });
  it('platform switches default to enabled', async () => {
    const s = make();
    assert.equal(await s.isPlatformEnabled('tiktok'), true);
    await s.setPlatformEnabled('tiktok', false);
    assert.equal(await s.isPlatformEnabled('tiktok'), false);
  });
});

describe('review fixes (regression tests)', () => {
  it('provider-supplied quality labels are HTML-escaped in the info message', async () => {
    const { infoText } = await import('../src/i18n/ar.ts');
    const text = infoText(
      { platform: 'tiktok', canonicalUrl: 'https://x', contentType: 'video', formats: [{ id: 'a', kind: 'video', url: 'https://c.example.com/a', quality: '<a href="tg://user?id=1">1080p</a>' }] },
      'TikTok',
    );
    assert.ok(!text.includes('<a href'));
    assert.ok(text.includes('&lt;a href'));
  });
  it('callback ids are parsed strictly', async () => {
    const { intArg } = await import('../src/telegram/handlers/admin-core.ts');
    for (const bad of ['1e3', '0x10', ' 1', '1 ', '', '-', '1.5', 'NaN', '9'.repeat(16)]) assert.throws(() => intArg(bad), /./, bad);
    assert.equal(intArg('42'), 42);
    assert.equal(intArg('-7'), -7);
    assert.throws(() => intArg(undefined));
  });
  it('the maximum upload size setting is capped at 40 MB (Worker memory)', async () => {
    const db = new Db(createTestDb());
    const s = new SettingsService(new SettingsRepo(db), () => 1);
    assert.ok(await s.set('max_file_mb', '41'));
    assert.equal(await s.set('max_file_mb', '40'), null);
  });
});
