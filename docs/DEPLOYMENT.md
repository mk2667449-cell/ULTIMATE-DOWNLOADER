<div dir="rtl">

# دليل النشر

> هذه تعليمات تنفّذها أنت. لم يُنفَّذ أي نشر أو ضبط Webhook فعلي أثناء بناء المشروع.

## 1) المتطلبات

- Node.js **22.18+** و npm.
- حساب Cloudflare (الخطة المدفوعة موصى بها للإنتاج؛ راجع القيود في ARCHITECTURE).
- توكن بوت من @BotFather، ومعرّفك الرقمي (`OWNER_ID`).

## 2) التثبيت

```bash
npm install
npx wrangler login
```

## 3) قاعدة D1

```bash
npx wrangler d1 create ultimate-downloader-db
```
ضع `database_id` في `wrangler.jsonc` (`d1_databases[0].database_id`). ثم:

```bash
npm run db:migrate:remote
```

## 4) النشر الأول

```bash
npm run deploy
```
احتفظ برابط الـ Worker. يمكنك تغيير اسم الخدمة من `name` في `wrangler.jsonc` دون المساس بالكود.

## 5) الأسرار

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put OWNER_ID
npx wrangler secret put PROVIDER_API_URL     # اختياري (https فقط)
npx wrangler secret put PROVIDER_API_KEY     # اختياري
```
- `TELEGRAM_WEBHOOK_SECRET`: 16–256 حرفًا من `A-Z a-z 0-9 _ -`.
- لا ضرورة لإعادة النشر بعد تغيير الأسرار.
- بدون `PROVIDER_API_URL` يعمل البوت لكن التنزيل يعتذر (`RESOLVER_NOT_CONFIGURED`).

## 6) Webhook

```bash
export TELEGRAM_BOT_TOKEN=...
export TELEGRAM_WEBHOOK_SECRET=...      # نفس قيمة سر Worker
export WORKER_URL=https://<name>.<account>.workers.dev
npm run webhook:set       # يسجّل  $WORKER_URL/webhook  مع secret_token
npm run webhook:info      # يعرض الحالة وآخر خطأ
npm run webhook:delete    # عند الحاجة
```
أو يدويًا:
```bash
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=$WORKER_URL/webhook" -d "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","callback_query"]'
```

## 7) التحقق

1. `GET $WORKER_URL/health` ⇒ `{"status":"ok","db":true,...}`.
2. أرسل `/start` للبوت.
3. من حساب المالك: `/admin` ⇒ لوحة التحكم ⇒ 🩺 حالة النظام (D1 / Webhook / Queues / خدمة التنزيل).
4. سجلات مباشرة: `npx wrangler tail`.

## 8) Cron

مُعرَّف في `wrangler.jsonc` (`* * * * *`) ويُنشر تلقائيًا. المهام: متابعة البث، استرداد المهام العالقة، انتهاء الصلاحية، تنظيف كل 15 دقيقة، فحص القنوات كل ساعة.

## 9) Queues (اختياري)

```bash
npx wrangler queues create ultimate-downloads
npx wrangler queues create ultimate-broadcast
```
ثم أزل التعليق عن قسم `queues` في `wrangler.jsonc` وانشر. تحقق من توفر Queues في خطة حسابك. تُنصح للملفات الكبيرة والبث الكبير.

## 10) R2

لا يحتاج المشروع R2 في هذا الإصدار (لا ملفات مؤقتة). إن رغبت بإضافته لاحقًا فأضف الربط في `wrangler.jsonc` واستخدمه في خدمة التنزيل.

## 11) التطوير المحلي

```bash
cp .dev.vars.example .dev.vars   # املأ القيم
npm run db:migrate:local
npm run dev
```
لاختبار Webhook محليًا استخدم نفقًا (مثل `cloudflared tunnel --url http://localhost:8787`) ثم سجّل رابطه كـ Webhook مؤقت.

## 12) CI على GitHub

`.github/workflows/ci.yml` ينفّذ: تثبيت، typecheck، lint، اختبارات، check:project، build. **لا يوجد نشر تلقائي.** للنشر الآلي أضف `CLOUDFLARE_API_TOKEN` و`CLOUDFLARE_ACCOUNT_ID` كأسرار مستودع وبيئة محمية بموافقة يدوية، ثم أضف job يعتمد على `verify`.

## 13) الإنتاج: قائمة تحقق

- [ ] `database_id` الحقيقي في `wrangler.jsonc` (ليس سرًا، لكن لا ترفعه إن كان المستودع عامًا ولا تريد كشفه).
- [ ] الأسرار الثلاثة مضبوطة، و`OWNER_ID` صحيح.
- [ ] Webhook مضبوط مع secret، و`webhook:info` بلا أخطاء.
- [ ] البوت مشرف في كل قنوات الاشتراك.
- [ ] خدمة Resolver مختبرة مع كل منصة تنوي دعمها.
- [ ] اختبرت التراجع: `npx wrangler rollback`.

</div>
