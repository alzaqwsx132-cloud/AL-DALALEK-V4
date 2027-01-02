/*
# إصلاح مهلة قراءة السندات وأرصدة المخزون

1. الهدف
- إزالة سبب انتهاء المهلة الذي كان ينتج عن تطبيق صلاحية الرؤية على كل صف أثناء قراءة القوائم والأرصدة.
- الحفاظ على نفس نطاق البيانات المسموح به لكل مستخدم، دون حذف أو تعديل أي سجل.

2. الفهارس
- إضافة فهرس على `vouchers` حسب النوع والتاريخ والمعرّف لدعم صفحات قائمة السندات.
- إضافة فهرس على `transactions.voucher_id` لتسريع تجميع تفاصيل السندات.

3. دوال القراءة
- تحديث `read_voucher_list_summary` و`read_stock_levels_compact` و`read_department_balances_compact` إلى دوال خادمية آمنة.
- حل هوية المستخدم ونطاق الأصناف والأقسام مرة واحدة لكل استدعاء.
- تنفيذ التصفية داخل الاستعلام قبل إعادة JSON، مع الحفاظ على شكل النتائج الحالي.
- عند تعذر تحديد مستخدم نشط، لا تعيد الدوال أي بيانات.

4. الأمان والصلاحيات
- الدوال لا تعرض إلا السندات والأصناف والأقسام الواقعة ضمن نطاق المستخدم، والمدير يرى البيانات المسموح بها حاليًا.
- إزالة صلاحية التنفيذ العامة ثم منح التنفيذ لأدوار `anon` و`authenticated` لأن التطبيق يستدعي هذه الدوال عبر RPC.
- لا توجد جداول أو أعمدة جديدة، ولا تغيير في سياسات RLS أو البيانات الحالية.

5. ملاحظات التشغيل
- التغيير قابل لإعادة التطبيق باستخدام `IF NOT EXISTS`.
- تم الحفاظ على حسابات أرصدة المستودعات والأقسام الأصلية، بما في ذلك الحركات المعتمدة والتحويلات.
*/

CREATE INDEX IF NOT EXISTS vouchers_type_created_id_idx
  ON public.vouchers (voucher_type, created_at DESC, id);

CREATE INDEX IF NOT EXISTS transactions_voucher_id_idx
  ON public.transactions (voucher_id);

CREATE OR REPLACE FUNCTION public.read_voucher_list_summary(
  p_types text[],
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $sql$
WITH profile AS MATERIALIZED (
  SELECT u.id AS actor_id, u.role, s.item_ids, s.department_ids
  FROM (SELECT COALESCE(dalalek_stocktake.record_actor(), public.current_app_user_id()) AS id) actor
  JOIN public.app_users u ON u.id = actor.id AND u.is_active
  LEFT JOIN public.user_record_visibility s ON s.user_id = u.id
), headers AS MATERIALIZED (
  SELECT v.*
  FROM public.vouchers v
  CROSS JOIN profile p
  WHERE v.voucher_type = ANY(p_types)
    AND (
      p.role = 'admin'
      OR (
        (v.department_id IS NULL OR p.department_ids IS NULL OR v.department_id = ANY(p.department_ids))
        AND (v.to_department_id IS NULL OR p.department_ids IS NULL OR v.to_department_id = ANY(p.department_ids))
        AND NOT EXISTS (
          SELECT 1
          FROM public.transactions t
          WHERE t.voucher_id = v.id
            AND (
              (p.item_ids IS NOT NULL AND NOT COALESCE(t.item_id = ANY(p.item_ids), false))
              OR (p.department_ids IS NOT NULL AND t.department_id IS NOT NULL
                  AND NOT COALESCE(t.department_id = ANY(p.department_ids), false))
              OR (p.department_ids IS NOT NULL AND t.to_department_id IS NOT NULL
                  AND NOT COALESCE(t.to_department_id = ANY(p.department_ids), false))
            )
        )
      )
    )
  ORDER BY v.created_at DESC, v.id
  OFFSET greatest(coalesce(p_offset, 0), 0)
  LIMIT least(greatest(coalesce(p_limit, 200), 1), 200)
), groups AS (
  SELECT t.voucher_id, t.item_id, sum(t.quantity) AS quantity, min(t.line_no) AS first_line
  FROM public.transactions t
  JOIN headers h ON h.id = t.voucher_id
  GROUP BY t.voucher_id, t.item_id
), summaries AS (
  SELECT g.voucher_id,
    jsonb_agg(jsonb_build_object(
      'item_id', g.item_id,
      'quantity', g.quantity,
      'items', CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object(
        'name', i.name, 'code', i.code, 'unit', i.unit
      ) END
    ) ORDER BY g.first_line, g.item_id) AS materials
  FROM groups g
  LEFT JOIN public.items i ON i.id = g.item_id
  GROUP BY g.voucher_id
)
SELECT coalesce(jsonb_agg(
  to_jsonb(h) || jsonb_build_object(
    'warehouses', CASE WHEN w.id IS NULL THEN NULL ELSE jsonb_build_object('name', w.name, 'code', w.code) END,
    'to_warehouses', CASE WHEN tw.id IS NULL THEN NULL ELSE jsonb_build_object('name', tw.name, 'code', tw.code) END,
    'departments', CASE WHEN d.id IS NULL THEN NULL ELSE jsonb_build_object('name', d.name, 'code', d.code) END,
    'to_departments', CASE WHEN td.id IS NULL THEN NULL ELSE jsonb_build_object('name', td.name, 'code', td.code) END,
    'materials', coalesce(s.materials, '[]'::jsonb)
  ) ORDER BY h.created_at DESC, h.id
), '[]'::jsonb)
FROM headers h
LEFT JOIN summaries s ON s.voucher_id = h.id
LEFT JOIN public.warehouses w ON w.id = h.warehouse_id
LEFT JOIN public.warehouses tw ON tw.id = h.to_warehouse_id
LEFT JOIN public.departments d ON d.id = h.department_id
LEFT JOIN public.departments td ON td.id = h.to_department_id;
$sql$;

REVOKE ALL ON FUNCTION public.read_voucher_list_summary(text[], integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_voucher_list_summary(text[], integer, integer) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.read_stock_levels_compact()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $sql$
WITH profile AS MATERIALIZED (
  SELECT u.id AS actor_id, u.role, s.item_ids
  FROM (SELECT COALESCE(dalalek_stocktake.record_actor(), public.current_app_user_id()) AS id) actor
  JOIN public.app_users u ON u.id = actor.id AND u.is_active
  LEFT JOIN public.user_record_visibility s ON s.user_id = u.id
), warehouse_balances AS (
  SELECT m.item_id, m.warehouse_id, sum(m.delta) AS balance
  FROM (
    SELECT t.item_id, t.warehouse_id,
      CASE WHEN t.transaction_type = ANY(ARRAY['receipt'::text, 'return'::text])
        THEN t.quantity ELSE -t.quantity END AS delta
    FROM public.transactions t
    WHERE t.status = 'approved'
      AND t.warehouse_id IS NOT NULL
      AND t.transaction_type = ANY(ARRAY['receipt'::text, 'return'::text, 'issue'::text, 'transfer_wh'::text])
    UNION ALL
    SELECT t.item_id, t.to_warehouse_id, t.quantity
    FROM public.transactions t
    WHERE t.status = 'approved'
      AND t.transaction_type = 'transfer_wh'
      AND t.to_warehouse_id IS NOT NULL
  ) m
  GROUP BY m.item_id, m.warehouse_id
), levels AS (
  SELECT coalesce(b.item_id, t.item_id) AS item_id,
    coalesce(b.warehouse_id, t.warehouse_id) AS warehouse_id,
    coalesce(b.balance, 0) AS balance,
    t.min_quantity
  FROM warehouse_balances b
  FULL JOIN public.stock_thresholds t USING (item_id, warehouse_id)
  CROSS JOIN profile p
  WHERE p.role = 'admin' OR p.item_ids IS NULL OR coalesce(b.item_id, t.item_id) = ANY(p.item_ids)
)
SELECT coalesce(jsonb_agg(jsonb_build_object(
  'item_id', i.id,
  'item_name', i.name,
  'item_code', i.code,
  'item_unit', i.unit,
  'warehouse_id', w.id,
  'warehouse_name', w.name,
  'warehouse_code', w.code,
  'balance', l.balance,
  'min_quantity', l.min_quantity
) ORDER BY i.id, w.id), '[]'::jsonb)
FROM levels l
JOIN public.items i ON i.id = l.item_id
JOIN public.warehouses w ON w.id = l.warehouse_id;
$sql$;

REVOKE ALL ON FUNCTION public.read_stock_levels_compact() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_stock_levels_compact() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.read_department_balances_compact()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $sql$
WITH profile AS MATERIALIZED (
  SELECT u.id AS actor_id, u.role, s.item_ids, s.department_ids
  FROM (SELECT COALESCE(dalalek_stocktake.record_actor(), public.current_app_user_id()) AS id) actor
  JOIN public.app_users u ON u.id = actor.id AND u.is_active
  LEFT JOIN public.user_record_visibility s ON s.user_id = u.id
), department_balances AS (
  SELECT m.item_id, m.department_id, sum(m.delta) AS balance
  FROM (
    SELECT t.item_id, t.department_id,
      CASE WHEN t.transaction_type = 'issue' THEN t.quantity ELSE -t.quantity END AS delta
    FROM public.transactions t
    WHERE t.status = 'approved'
      AND t.department_id IS NOT NULL
      AND t.transaction_type = ANY(ARRAY['issue'::text, 'return'::text, 'transfer_dept'::text])
    UNION ALL
    SELECT t.item_id, t.to_department_id, t.quantity
    FROM public.transactions t
    WHERE t.status = 'approved'
      AND t.transaction_type = 'transfer_dept'
      AND t.to_department_id IS NOT NULL
  ) m
  GROUP BY m.item_id, m.department_id
), visible_balances AS (
  SELECT b.*
  FROM department_balances b
  CROSS JOIN profile p
  WHERE (p.role = 'admin' OR p.item_ids IS NULL OR b.item_id = ANY(p.item_ids))
    AND (p.role = 'admin' OR p.department_ids IS NULL OR b.department_id = ANY(p.department_ids))
    AND b.balance > 0
)
SELECT coalesce(jsonb_agg(jsonb_build_object(
  'department_id', d.id,
  'department_name', d.name,
  'department_code', d.code,
  'item_id', i.id,
  'item_name', i.name,
  'item_code', i.code,
  'item_unit', i.unit,
  'balance', b.balance
) ORDER BY d.id, i.id), '[]'::jsonb)
FROM visible_balances b
JOIN public.departments d ON d.id = b.department_id
JOIN public.items i ON i.id = b.item_id;
$sql$;

REVOKE ALL ON FUNCTION public.read_department_balances_compact() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_department_balances_compact() TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
