<div dir="rtl">

# قاعدة البيانات (Cloudflare D1)

الملف: `migrations/0001_init.sql`. كل الأوقات **UNIX epoch بالثواني (UTC)**. الترحيلات قابلة للتكرار الآمن (`IF NOT EXISTS`) وتُختبر في `tests/db.test.ts`.

## الجداول

| الجدول | الغرض | أهم الأعمدة / القيود |
|---|---|---|
| `users` | المستخدمون | `telegram_id UNIQUE`، `is_banned`/`bot_blocked` (CHECK 0/1)، فهارس على التسجيل وآخر نشاط واسم المستخدم |
| `user_notes` | ملاحظات إدارية | FK → users (CASCADE) |
| `admins` | الطاقم | `role` CHECK ∈ owner/admin/moderator/support، `permissions` JSON اختياري. **المالك يُحدَّد فقط بـ `OWNER_ID`** |
| `channels` | الاشتراك الإجباري | `chat_id UNIQUE`، `position`، `is_active`، `bot_ok`، `last_error` |
| `downloads` | المهام وسجل الاستخدام | `status` CHECK للحالات الثماني، `source_url` منقّى، `metadata` JSON، `dedupe_key`، فهرس فريد جزئي للمهام النشطة |
| `download_cache` | تخزين مؤقت لنتائج التحليل | `cache_key UNIQUE`، `expires_at` (10 دقائق) |
| `pending_requests` | رابط ينتظر إتمام الاشتراك | مفتاحه `user_id` (طلب واحد لكل مستخدم) |
| `broadcasts` | عمليات البث | الحالات RUNNING/COMPLETED/CANCELLED/FAILED، عدّادات، `next_run_at` |
| `broadcast_recipients` | مستلمو البث | `UNIQUE(broadcast_id, user_id)`، الحالات PENDING/SENDING/SENT/FAILED/BLOCKED |
| `settings` | الإعدادات الديناميكية | `key/value`؛ المفاتيح الديناميكية: `platform.<id>.enabled` و`err.<CODE>`؛ ما يبدأ بـ `_` داخلي |
| `system_logs` | أخطاء وتحذيرات (بعد إخفاء الأسرار) | تُحذف بعد 30 يومًا |
| `admin_state` | حالة محادثة الإدارة متعددة الخطوات | |
| `processed_updates` | منع معالجة update مرتين | تُحذف بعد يومين |
| `rate_limits` | عدّادات نافذة ثابتة | تُحذف بعد يوم |

> الجداول الإضافية عن المقترح: `user_notes`, `pending_requests`, `admin_state`, `processed_updates`, `rate_limits`.

## المعاملات (Transactions)

يستخدم المشروع `D1.batch()` (ذرّي) حيث يلزم: إنشاء مستلمي البث وتحديث العدّاد، إعادة ترتيب القنوات، تحديث حالات المستلمين. اختبار `D1 batch is atomic` يتحقق من التراجع الكامل عند فشل أي جملة.

## تشغيل الترحيلات

```bash
npm run db:migrate:local     # محليًا
npm run db:migrate:remote    # على Cloudflare
npx wrangler d1 migrations list DB --remote
```

## إضافة ترحيل جديد

1. أنشئ `migrations/0002_<name>.sql` (الأرقام تصاعدية، ولا تعدّل ملفًا طُبِّق سابقًا).
2. اجعله آمنًا للتكرار (`IF NOT EXISTS` / `ADD COLUMN` مع فحص).
3. حدّث الواجهات في المستودعات المعنية وأضف اختبارًا في `tests/db.test.ts`.

## ملاحظات

- الاختبارات تشغّل SQLite الحقيقي عبر `node:sqlite` بواجهة D1؛ لكنها **ليست** Miniflare/D1 الفعلية، فجرّب الترحيل على قاعدة D1 تجريبية قبل الإنتاج.
- ما يُخزَّن عن المستخدم: معرّف Telegram، الاسم، اسم المستخدم. **لا تُخزَّن** بيانات تسجيل دخول أو رموز وصول.

</div>
