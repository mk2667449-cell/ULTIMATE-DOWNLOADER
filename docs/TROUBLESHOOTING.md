<div dir="rtl">

# استكشاف الأخطاء

أول خطوة دائمًا: `npx wrangler tail` ثم زر **🩺 حالة النظام** في لوحة الإدارة، ثم `npm run webhook:info`.

| العَرَض | السبب المحتمل | الحل |
|---|---|---|
| البوت لا يرد إطلاقًا | Webhook غير مضبوط أو سر غير مطابق | `npm run webhook:info`؛ تأكد أن `TELEGRAM_WEBHOOK_SECRET` في Worker = المستخدم في `webhook:set`. 403 في السجل = سر مختلف |
| `/health` يعطي 503 | D1 غير مربوط/الترحيلات لم تُطبَّق | تحقق من `database_id` ثم `npm run db:migrate:remote` |
| `no such table` في السجلات | لم تُطبَّق الترحيلات على القاعدة البعيدة | `npm run db:migrate:remote` |
| `/admin` لا يعمل | `OWNER_ID` خاطئ أو غير مضبوط | `wrangler secret put OWNER_ID` بمعرّفك الرقمي (من @userinfobot) |
| «خدمة التنزيل غير مفعّلة» | `PROVIDER_API_URL` غير مضبوط أو ليس https | اضبطه (راجع PROVIDERS.md) |
| «تعذّر تحليل هذا المحتوى» | فشل الـ Resolver | افحص الـ Resolver مباشرة؛ السجل يحمل `download.failed` + الرمز |
| الاشتراك الإجباري لا يتحقق | البوت ليس مشرفًا في القناة | اجعله مشرفًا ثم 🧪 اختبار الصلاحية. الأخطاء تُسجَّل في `channels.last_error` وتصلك كتنبيه |
| المستخدم مشترك لكن يُطلب منه الاشتراك | معرّف قناة خاطئ (يجب أن يبدأ بـ -100 للقنوات الكبرى) | احذف القناة وأضفها بـ `@username` |
| «الملف أكبر من الحد» | الحجم > `max_file_mb` أو أكبر من حد Telegram (50MB) | ارفع الحد (حتى 40) أو استخدم الرابط المباشر المعروض |
| فشل إرسال ملفات كبيرة فقط | `waitUntil` انتهت مهلته | فعّل Queues (DEPLOYMENT §9) |
| البث بطيء | وضع بلا Queues: ≈25 ث لكل تنفيذ ثم Cron كل دقيقة | فعّل Queues، أو زد حجم الدفعة |
| `Too many subrequests` | عدد القنوات كبير في الخطة المجانية (50 طلبًا/استدعاء) | قلّل القنوات أو انتقل للخطة المدفوعة |
| `Illegal invocation` | استدعاء `fetch` بسياق خاطئ | لا تخزّن `fetch` في خاصية كائن مباشرة؛ المشروع يغلّفه في `App` |
| رسائل HTML تظهر بأوسمة خام | نص خارجي غير مهرَّب | استخدم `escapeHtml` |
| `UNIQUE constraint failed: downloads.dedupe_key` | محاولة مهمة مكررة | سلوك متوقع (يُعالَج كـ DUPLICATE) |
| زر قديم يقول «انتهت صلاحية الطلب» | تجاوزت المهمة `job_ttl_minutes` | أرسل الرابط من جديد |
| الاختبارات تفشل بـ `ExperimentalWarning`/`node:sqlite` | إصدار Node قديم | استخدم Node ≥ 22.18 |
| `wrangler deploy` يشتكي من `database_id` | بقي النص البديل | ضع المعرّف الحقيقي |

## تفعيل سجلات أكثر
`console.log` JSON منظَّم يظهر في `wrangler tail` وفي Workers Logs (مفعّلة في `wrangler.jsonc`). التحذيرات والأخطاء تُخزَّن أيضًا في `system_logs` وتظهر في 🩺 حالة النظام.

## استرجاع
```bash
npx wrangler deployments list
npx wrangler rollback
```

</div>
