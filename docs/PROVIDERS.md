<div dir="rtl">

# المزودون (Providers) وخدمة المعالجة (Resolver)

## المفهومان

- **Provider** (داخل المشروع، ملف لكل منصة): يعرف نطاقات المنصة، يتعرف على أنماط روابط المحتوى، يحوّلها إلى **رابط قانوني** (Canonical)، ويعلن قدراتها. **لا يجلب وسائط.**
- **Resolver** (خدمة HTTPS خارجية تديرها أنت): تستلم الرابط القانوني وتعيد روابط الوسائط الفعلية. هذا هو الجزء الذي لا يمكن تشغيله داخل Workers.

> المشروع لا يحاول تجاوز DRM أو تسجيل الدخول أو المحتوى الخاص. إن أعاد الـ Resolver `private` أو `login_required` أو `drm` يعتذر البوت للمستخدم.

## واجهة الـ Resolver

ضبطها: الأسرار `PROVIDER_API_URL` (**https فقط**) و`PROVIDER_API_KEY` (اختياري ⇒ `Authorization: Bearer <key>`).

### الطلب
```http
POST {PROVIDER_API_URL}/resolve
Content-Type: application/json
Authorization: Bearer <PROVIDER_API_KEY>

{ "url": "https://www.tiktok.com/@user/video/7234567890123456789", "platform": "tiktok" }
```
مهلة 20 ثانية. يُعاد الطلب مرة واحدة عند أخطاء الشبكة/5xx. حجم الاستجابة ≤ 512KB.

### الاستجابة الناجحة (200)
```json
{
  "ok": true,
  "title": "عنوان المحتوى",
  "author": "اسم الناشر",
  "thumbnail": "https://cdn.example.com/thumb.jpg",
  "duration": 83,
  "contentType": "video",
  "formats": [
    { "id": "v1080", "kind": "video", "url": "https://cdn.example.com/v1080.mp4", "height": 1080, "ext": "mp4", "size": 12000000 },
    { "id": "a1",    "kind": "audio", "url": "https://cdn.example.com/a.mp3", "ext": "mp3", "size": 1500000, "quality": "128kbps" },
    { "id": "i1",    "kind": "image", "url": "https://cdn.example.com/1.jpg" }
  ]
}
```
- `kind` ∈ `video` | `audio` | `image`. `height` للفيديو فقط. `size` بالبايت (مهم لقرار الإرسال). كل `url` يجب أن يكون **https بنطاق عام** (تُحذف الصيغ التي تشير إلى عناوين IP أو شبكات داخلية).
- **الفيديو المرسل يجب أن يحتوي صوتًا** (أو وفّر صيغة مدموجة). البوت لا يدمج مسارات.
- زر **الصوت لا يظهر** إلا إذا أعاد الـ Resolver صيغة `audio` (لا يوجد FFmpeg داخل Workers). الجودات المعروضة هي الموجودة فعلًا فقط.

### الفشل المنظَّم (200 أو 4xx)
```json
{ "ok": false, "error": "private" }
```
| `error` | رسالة المستخدم |
|---|---|
| `private` / `login_required` / `drm` | المحتوى خاص أو يتطلب تسجيل دخول |
| `unavailable` / `not_found` / `removed` | المحتوى غير متاح |
| `unsupported` | نوع رابط غير مدعوم |
| `no_media` | لا توجد وسائط قابلة للتنزيل |
| غير ذلك | تعذّر التحليل |

حالات HTTP: `404/410/451` ⇒ غير متاح، `429` ⇒ مشغولة، `5xx` ⇒ إعادة محاولة ثم فشل، `401/403` ⇒ فشل (راجع المفتاح).

## الروابط المدعومة لكل منصة

| المنصة | الأنماط المقبولة | ملاحظات |
|---|---|---|
| TikTok | `/@user/video/<id>`، `/@user/photo/<id>`، `vm.`/`vt.tiktok.com`، `/t/<code>` | الروابط القصيرة تُوسَّع بأمان |
| Instagram | `/p/`، `/reel/`، `/reels/`، `/tv/`، `/<user>/p|reel/<code>` | **لا Stories** (تتطلب تسجيل دخول) |
| YouTube | `watch?v=`، `youtu.be/`، `/shorts/`، `/live/`، `/embed/` | لا قوائم تشغيل ولا قنوات |
| Facebook | `/watch/?v=`، `/reel/`، `/<page>/videos/<id>`، `/share/v|r|p/`، `fb.watch`، `/posts/`، `photo.php?fbid=` | العام فقط |
| X | `/<user>/status/<id>` | |
| Pinterest | `/pin/<id>`، `pin.it`، نطاقات الدول | |
| Reddit | `/r/<sub>/comments/<id>`، `/r/<sub>/s/<code>`، `v.redd.it`، `redd.it` | |
| Snapchat | `/spotlight/<id>`، `/t/<code>` | **Spotlight العام فقط** |
| Threads | `/@user/post/<code>` (`threads.net/.com`) | |
| Vimeo | `/<id>`، `/<id>/<hash>`، `player.vimeo.com/video/<id>`، `/channels/…` | |
| Dailymotion | `/video/<id>`، `dai.ly/<id>` | |
| Twitch | **Clips فقط** (`clips.twitch.tv/<slug>`، `/<ch>/clip/<slug>`) | لا بث مباشر ولا VOD |

## حالة الاختبار (صراحةً)

المختبَر آليًا لكل منصة: التعرف على الروابط، الصيغة القانونية، رفض الروابط المقلدة، ربط أخطاء الـ Resolver برسائل المستخدم. **غير مختبَر:** أي تنزيل حقيقي من أي منصة (لا يوجد Resolver حقيقي ولا شبكة أثناء البناء). اختبر كل منصة بنفسك قبل إعلان دعمها، وعطّل ما لم يعمل من `⚙️ الإعدادات ← 🌐 تفعيل/تعطيل المنصات`.

## إضافة Provider جديد

1. أضف المعرّف إلى `PLATFORM_IDS` في `src/types/index.ts`.
2. أنشئ `src/downloader/providers/<name>.provider.ts`:
```ts
import { BaseProvider, segments } from './base.provider.ts';
import type { PlatformId } from '../../types/index.ts';
import type { ParsedLink, ProviderCapabilities } from '../types.ts';

export class ExampleProvider extends BaseProvider {
  readonly id: PlatformId = 'example';
  readonly displayName = 'Example';
  readonly hosts = ['example.com'];                 // النطاق ونطاقاته الفرعية
  override readonly shortHosts = ['ex.am'];         // اختياري: روابط قصيرة تُوسَّع
  readonly capabilities: ProviderCapabilities = { video: true, audio: false, images: true, albums: false };

  parse(url: URL): ParsedLink | null {
    const [kind, id] = segments(url);
    if (kind !== 'v' || !id || !/^\w{6,20}$/.test(id)) return null;   // تحقق صارم
    return this.link(`https://example.com/v/${id}`, id, 'video');
  }
}
```
3. سجّله في `providers/index.ts` (`createDefaultRegistry`).
4. أضف حالات إلى `tests/detector.test.ts` (روابط صحيحة، قصيرة، ومرفوضة).
5. `npm run typecheck && npm test`.

قواعد: لا تقبل رابطًا لا يطابق نمط محتوى محدد؛ الصيغة القانونية يجب ألا تحمل بارامترات تتبع؛ النطاقات تُطابق بالنهاية (`example.com` و`*.example.com`) فلا تنجح النطاقات المقلدة.

</div>
