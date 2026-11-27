<div dir="rtl">

# ULTIMATE SOCIAL DOWNLOADER BOT

بوت Telegram لتنزيل الوسائط من منصات التواصل الاجتماعي، مبني على **Cloudflare Workers + D1** بلغة **TypeScript**، مع لوحة تحكم كاملة داخل Telegram.

**المطور والمالك:** SALEH AL-KHULAIFI — صالح الخليفي

> ⚠️ **اقرأ هذا أولًا — حدود حقيقية:** Cloudflare Workers **لا يستطيع تشغيل yt-dlp أو FFmpeg**. لذلك يفصل المشروع بين:
> 1. **ما هو منفَّذ ومُختبَر هنا:** اكتشاف المنصة وتنقية الروابط وحماية SSRF، محرك المهام والحالات، الاشتراك الإجباري، البطاقات والأزرار، الإرسال إلى Telegram، لوحة الإدارة، البث الجماعي، الإحصائيات، قاعدة D1.
> 2. **ما يحتاج إعدادًا خارجيًا من طرفك:** *خدمة معالجة* (Resolver) عبر HTTPS تستخرج روابط الوسائط الفعلية. الواجهة موثّقة في [docs/PROVIDERS.md](docs/PROVIDERS.md). **بدونها يعمل البوت كاملًا لكنه يعتذر للمستخدم بأن خدمة التنزيل غير مفعّلة.**
>
> لم تُجرَّب أي منصة تنزيل حقيقية (انظر `BUILD-REPORT.md`). لا يدّعي المشروع دعم منصة قبل أن تختبرها مع خدمتك.

## المزايا

| القسم | التفاصيل |
|---|---|
| المنصات | TikTok، Instagram، YouTube، Facebook، X، Pinterest، Reddit، Snapchat (Spotlight العام)، Threads، Vimeo، Dailymotion، Twitch (Clips) — كل منصة Provider مستقل |
| تجربة المستخدم | رسائل عربية، بطاقة معلومات (عنوان/منصة/نوع/مدة/صورة مصغرة)، جودة عالية + الجودات الموجودة فعليًا فقط، صوت وصور وألبومات، معلومات المحتوى |
| الاشتراك الإجباري | قنوات غير محدودة عمليًا، تحقق حقيقي بـ `getChatMember`، استكمال الطلب تلقائيًا بعد الاشتراك، إدارة كاملة من Telegram |
| الإدارة | RBAC (Owner/Admin/Moderator/Support)، مستخدمون وحظر وملاحظات، سجل عمليات + CSV، إحصائيات يومية/أسبوعية/شهرية/إجمالية، بث جماعي بمعاينة وتأكيد، إعدادات ديناميكية، مراقبة النظام |
| الأمان | سر Webhook، منع SSRF، تحديد المعدل، منع التكرار، تنقية الروابط في السجلات، عدم تسريب الأسرار |
| التشغيل | Serverless، D1، Cron، Queues اختيارية (يعمل بدونها) |

## بنية سريعة

```
src/
  index.ts            نقطة الدخول: /health، /webhook، Cron، Queue
  app.ts              تجميع الاعتماديات لكل طلب
  telegram/           عميل Bot API، Webhook، المعالجات (start, messages, callbacks, admin-*)
  downloader/         detector, validator (SSRF), engine, resolver, providers/*
  services/           subscription, download, broadcast, statistics, admin (RBAC), health, user
  database/           client + repositories (D1)
  keyboards/ i18n/ config/ middleware/ queues/ utils/ types/
migrations/           ترحيلات D1
tests/                اختبارات (SQLite حقيقي كبديل لـ D1)
docs/                 الوثائق
```

## التشغيل السريع (محليًا)

المتطلبات: Node.js **22.18+**، حساب Cloudflare، بوت من [@BotFather](https://t.me/BotFather)، ومعرّفك الرقمي من [@userinfobot](https://t.me/userinfobot).

```bash
npm install
cp .dev.vars.example .dev.vars      # املأ القيم (الملف مستثنى من Git)
npm run db:migrate:local
npm run dev
```

## النشر على Cloudflare (خطوة بخطوة)

> الدليل التفصيلي: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). لم يُنفَّذ أي نشر فعلي من طرفي؛ هذه تعليمات لك.

1. **تسجيل الدخول:** `npx wrangler login`
2. **إنشاء قاعدة D1:**
   ```bash
   npx wrangler d1 create ultimate-downloader-db
   ```
   انسخ `database_id` الظاهر إلى `wrangler.jsonc` بدل `REPLACE_WITH_YOUR_D1_DATABASE_ID`.
3. **تطبيق الترحيلات:** `npm run db:migrate:remote`
4. **النشر الأول** (ينشئ الـ Worker): `npm run deploy` — سيظهر رابط مثل `https://ultimate-social-downloader-bot.<account>.workers.dev`.
5. **الأسرار** (لا تضعها في أي ملف):
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET   # نص عشوائي: A-Z a-z 0-9 _ - (16 حرفًا فأكثر)
   npx wrangler secret put OWNER_ID                  # معرّفك الرقمي
   # اختياري: خدمة المعالجة
   npx wrangler secret put PROVIDER_API_URL
   npx wrangler secret put PROVIDER_API_KEY
   ```
   لتوليد سر عشوائي: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`
6. **ضبط Webhook:**
   ```bash
   export TELEGRAM_BOT_TOKEN=...  TELEGRAM_WEBHOOK_SECRET=...  WORKER_URL=https://<your-worker>.workers.dev
   npm run webhook:set
   npm run webhook:info
   ```
7. **تحقق:** افتح `https://<your-worker>.workers.dev/health` (يجب أن يظهر `"status":"ok"`) ثم أرسل `/start` للبوت و`/admin` من حساب المالك.
8. **الاشتراك الإجباري:** أضف البوت **مشرفًا** في القناة، ثم `/admin ← 📢 الاشتراك الإجباري ← ➕ إضافة قناة`.

## رفع المشروع إلى GitHub

```bash
git init
git add .
git commit -m "feat: ULTIMATE SOCIAL DOWNLOADER BOT"
git branch -M main
git remote add origin https://github.com/mk2667449-cell/ULTIMATE-DOWNLOADER.git
git push -u origin main
```
- إن كان المستودع يحتوي ملفات سابقة: `git pull origin main --rebase` ثم ادفع.
- شغّل `npm install` مرة واحدة وارفع `package-lock.json` (يستخدمه CI عبر `npm ci`).
- **لا** ترفع `.dev.vars` أو أي `.env` (مستثناة في `.gitignore`). تحقّق بـ `npm run check:project`.

## الأوامر

| الأمر | الوظيفة |
|---|---|
| `npm run typecheck` | فحص TypeScript (src + tests) |
| `npm run lint` | ESLint |
| `npm test` | الاختبارات (Node test runner + SQLite) |
| `npm run check:project` | أسرار، توافق Workers، استيرادات دائرية، ملفات مطلوبة |
| `npm run build` | `wrangler deploy --dry-run` |
| `npm run verify` | كل ما سبق معًا |

## الوثائق

[ARCHITECTURE](docs/ARCHITECTURE.md) · [DATABASE](docs/DATABASE.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) · [ADMIN_GUIDE](docs/ADMIN_GUIDE.md) · [PROVIDERS](docs/PROVIDERS.md) · [SECURITY](docs/SECURITY.md) · [TROUBLESHOOTING](docs/TROUBLESHOOTING.md) · [BUILD-REPORT](BUILD-REPORT.md)

## الترخيص

MIT — © SALEH AL-KHULAIFI — صالح الخليفي. استخدم البوت فقط مع محتوى مسموح بتنزيله، والتزم بشروط كل منصة وبحقوق المؤلف في بلدك.

</div>
