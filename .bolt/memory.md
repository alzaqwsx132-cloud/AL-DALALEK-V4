# Project memory

## Product intent & audience

- تطبيق عربي لإدارة السندات والقوائم المالية (لوحة معلومات، أرصدة مستودعات، تبويب Database لعرض/حفظ السندات).
- المستخدم النهائي يتعامل بواجهة عربية RTL.
- Backend: Supabase (جداول مثل `app_warehouse_stock_balances`، دوال Edge للعمليات الخادمية).

## Brand personality & voice

- نبرة تقنية واضحة ومباشرة بالعربية، مع شرح أسباب القرارات (مثل أسباب عدم مشاركة المفاتيح).

## Visual design & UX direction

- Vite + React + Tailwind + lucide-react، مسارات عبر `@/`.
- تخطيط لوحة تحكم مع تبويبات (Dashboard / أرصدة المستودعات / Database).
- جداول بيانات للسندات والأرصدة.

## Decisions, constraints & rationale

- مصدر اتصال Supabase: `src/lib/supabase.ts` يقرأ `VITE_SUPABASE_URL` و`VITE_SUPABASE_ANON_KEY` من بيئة المنصة (لا يوجد ملف `.env` في المشروع).
- سياسة أمنية: عدم عرض أو تخزين قيم المفاتيح (anon/service_role/DB URL) في الذاكرة أو الردود؛ توجيه المستخدم للوحة تحكم Supabase (Settings → API).
- `SUPABASE_SERVICE_ROLE_KEY` و`SUPABASE_DB_URL` متاحان فقط في بيئة الخوادم لدوال Edge، لا للمتصفح.

## Open questions & assumptions

- خطأ انتهاء مهلة استعلام في «أرصدة المستودعات» (`app_warehouse_stock_balances`) عند جلب لوحة المعلومات — سبب محتمل فهرس مفقود؛ بانتظار تأكيد المستخدم لتكرار/بطء العرض قبل الإصلاح.