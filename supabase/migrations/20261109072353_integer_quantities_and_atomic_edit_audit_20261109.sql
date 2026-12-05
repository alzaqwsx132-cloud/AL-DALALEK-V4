CREATE OR REPLACE FUNCTION public.voucher_header_snapshot(p_voucher vouchers)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
SELECT jsonb_build_object(
  'voucher_number', p_voucher.voucher_number,
  'voucher_type', p_voucher.voucher_type,
  'voucher_date', p_voucher.voucher_date,
  'status', p_voucher.status,
  'warehouse_id', p_voucher.warehouse_id,
  'warehouse_name', (SELECT w.name FROM warehouses w WHERE w.id = p_voucher.warehouse_id),
  'to_warehouse_id', p_voucher.to_warehouse_id,
  'to_warehouse_name', (SELECT w.name FROM warehouses w WHERE w.id = p_voucher.to_warehouse_id),
  'department_id', p_voucher.department_id,
  'department_name', (SELECT d.name FROM departments d WHERE d.id = p_voucher.department_id),
  'to_department_id', p_voucher.to_department_id,
  'to_department_name', (SELECT d.name FROM departments d WHERE d.id = p_voucher.to_department_id),
  'notes', p_voucher.notes
);
$function$;

CREATE OR REPLACE FUNCTION public.voucher_lines_snapshot(p_voucher_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'line_no', t.line_no,
  'status', t.status,
  'item_id', t.item_id,
  'item_code', i.code,
  'item_name', i.name,
  'unit', i.unit,
  'quantity', t.quantity,
  'quantity2', t.quantity2,
  'quantity3', t.quantity3,
  'notes', t.notes,
  'warehouse_id', t.warehouse_id,
  'warehouse_name', w.name,
  'to_warehouse_id', t.to_warehouse_id,
  'to_warehouse_name', tw.name,
  'department_id', t.department_id,
  'department_name', d.name,
  'to_department_id', t.to_department_id,
  'to_department_name', td.name
) ORDER BY t.line_no), '[]'::jsonb)
FROM transactions t
LEFT JOIN items i ON i.id = t.item_id
LEFT JOIN warehouses w ON w.id = t.warehouse_id
LEFT JOIN warehouses tw ON tw.id = t.to_warehouse_id
LEFT JOIN departments d ON d.id = t.department_id
LEFT JOIN departments td ON td.id = t.to_department_id
WHERE t.voucher_id = p_voucher_id;
$function$;

REVOKE EXECUTE ON FUNCTION public.voucher_header_snapshot(vouchers) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.voucher_lines_snapshot(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_voucher(p_user_id uuid, p_request_id uuid, p_voucher_type text, p_voucher_date date, p_warehouse_id uuid, p_to_warehouse_id uuid, p_department_id uuid, p_to_department_id uuid, p_notes text, p_lines jsonb, p_approve boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
v_existing uuid;
v_voucher_id uuid := gen_random_uuid();
v_number text;
v_line record;
v_n integer := 0;
v_wh uuid;
v_to_wh uuid;
v_dept uuid;
v_to_dept uuid;
BEGIN
IF p_request_id IS NOT NULL THEN
SELECT id INTO v_existing FROM vouchers WHERE request_id = p_request_id;
IF v_existing IS NOT NULL THEN
RETURN v_existing;
END IF;
END IF;

IF p_voucher_type NOT IN ('receipt','issue','return','transfer_wh','transfer_dept') THEN
RAISE EXCEPTION 'نوع السند غير صحيح';
END IF;
IF NOT user_can(p_user_id, 'transactions', 'add', p_voucher_type) THEN
RAISE EXCEPTION 'لا تملك صلاحية إضافة هذا النوع من السندات';
END IF;
IF p_approve AND NOT user_can(p_user_id, 'transactions', 'approve') THEN
RAISE EXCEPTION 'لا تملك صلاحية اعتماد السندات';
END IF;
IF p_voucher_date IS NULL THEN
RAISE EXCEPTION 'تاريخ السند مطلوب';
END IF;
IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN
RAISE EXCEPTION 'يجب إضافة مادة واحدة على الأقل';
END IF;

v_number := 'VO-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));

INSERT INTO vouchers (id, voucher_number, request_id, voucher_type, voucher_date, status,
warehouse_id, to_warehouse_id, department_id, to_department_id, notes, created_by)
VALUES (v_voucher_id, v_number, p_request_id, p_voucher_type, p_voucher_date, 'draft',
p_warehouse_id, p_to_warehouse_id, p_department_id, p_to_department_id,
NULLIF(btrim(p_notes), ''), p_user_id);

FOR v_line IN
SELECT * FROM jsonb_to_recordset(p_lines) AS l(
item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
department_id uuid, to_department_id uuid,
quantity numeric, quantity2 numeric, quantity3 numeric, notes text)
LOOP
v_n := v_n + 1;
v_wh := NULL; v_to_wh := NULL; v_dept := NULL; v_to_dept := NULL;

IF p_voucher_type IN ('receipt','issue','return','transfer_wh') THEN
v_wh := COALESCE(v_line.warehouse_id, p_warehouse_id);
END IF;
IF p_voucher_type = 'transfer_wh' THEN
v_to_wh := COALESCE(v_line.to_warehouse_id, p_to_warehouse_id);
END IF;
IF p_voucher_type IN ('issue','return','transfer_dept') THEN
v_dept := COALESCE(v_line.department_id, p_department_id);
END IF;
IF p_voucher_type = 'transfer_dept' THEN
v_to_dept := COALESCE(v_line.to_department_id, p_to_department_id);
END IF;

IF v_line.item_id IS NULL THEN
RAISE EXCEPTION 'يجب اختيار المادة في السطر %', v_n;
END IF;
IF v_line.quantity IS NULL OR v_line.quantity <= 0 THEN
RAISE EXCEPTION 'الكمية في السطر % يجب أن تكون أكبر من صفر', v_n;
END IF;
IF v_line.quantity <> trunc(v_line.quantity) THEN
RAISE EXCEPTION 'الكمية في السطر % يجب أن تكون عدداً صحيحاً بدون كسور', v_n;
END IF;
IF COALESCE(v_line.quantity2, 0) < 0 OR COALESCE(v_line.quantity3, 0) < 0 THEN
RAISE EXCEPTION 'الكميات الإضافية في السطر % لا يمكن أن تكون سالبة', v_n;
END IF;
IF COALESCE(v_line.quantity2, 0) <> trunc(COALESCE(v_line.quantity2, 0)) OR COALESCE(v_line.quantity3, 0) <> trunc(COALESCE(v_line.quantity3, 0)) THEN
RAISE EXCEPTION 'الكميات الإضافية في السطر % يجب أن تكون أعداداً صحيحة', v_n;
END IF;
IF v_wh IS NULL AND p_voucher_type IN ('receipt','issue','return','transfer_wh') THEN
RAISE EXCEPTION 'يجب تحديد المستودع في السطر %', v_n;
END IF;
IF p_voucher_type = 'transfer_wh' AND v_to_wh IS NULL THEN
RAISE EXCEPTION 'يجب تحديد المستودع المستلم في السطر %', v_n;
END IF;
IF p_voucher_type = 'transfer_wh' AND v_to_wh = v_wh THEN
RAISE EXCEPTION 'لا يمكن التحويل إلى المستودع نفسه في السطر %', v_n;
END IF;
IF v_dept IS NULL AND p_voucher_type IN ('issue','return','transfer_dept') THEN
RAISE EXCEPTION 'يجب تحديد القسم في السطر %', v_n;
END IF;
IF p_voucher_type = 'transfer_dept' AND v_to_dept IS NULL THEN
RAISE EXCEPTION 'يجب تحديد القسم المستلم في السطر %', v_n;
END IF;
IF p_voucher_type = 'transfer_dept' AND v_to_dept = v_dept THEN
RAISE EXCEPTION 'لا يمكن التحويل إلى القسم نفسه في السطر %', v_n;
END IF;

INSERT INTO transactions (transaction_number, transaction_type, item_id, warehouse_id, department_id,
to_warehouse_id, to_department_id, quantity, quantity2, quantity3, date, notes, status, voucher_id, line_no)
VALUES (v_number, p_voucher_type, v_line.item_id, v_wh, v_dept,
v_to_wh, v_to_dept, v_line.quantity, v_line.quantity2, v_line.quantity3, p_voucher_date,
NULLIF(btrim(v_line.notes), ''), 'draft', v_voucher_id, v_n);
END LOOP;

IF p_approve THEN
PERFORM approve_voucher(p_user_id, v_voucher_id);
END IF;

RETURN v_voucher_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.edit_voucher(p_user_id uuid, p_voucher_id uuid, p_warehouse_id uuid, p_to_warehouse_id uuid, p_department_id uuid, p_to_department_id uuid, p_notes text, p_lines jsonb, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
v_voucher vouchers%ROWTYPE;
v_after vouchers%ROWTYPE;
v_line record;
v_n integer := 0;
v_wh uuid;
v_to_wh uuid;
v_dept uuid;
v_to_dept uuid;
v_resolved jsonb := '[]'::jsonb;
v_keys text[];
v_k text;
v_old_header jsonb;
v_old_lines jsonb;
v_new_header jsonb;
v_new_lines jsonb;
v_actor_name text;
v_actor_username text;
BEGIN
SELECT * INTO v_voucher FROM vouchers WHERE id = p_voucher_id FOR UPDATE;
IF NOT FOUND THEN
RAISE EXCEPTION 'السند غير موجود';
END IF;
IF v_voucher.status NOT IN ('draft', 'approved') THEN
RAISE EXCEPTION 'لا يمكن تعديل سند حالته: %', v_voucher.status;
END IF;
IF NOT user_can(p_user_id, 'transactions', 'edit', v_voucher.voucher_type) THEN
RAISE EXCEPTION 'لا تملك صلاحية تعديل السندات';
END IF;
IF v_voucher.status = 'approved' AND NOT user_can(p_user_id, 'transactions', 'edit_approved', v_voucher.voucher_type) THEN
RAISE EXCEPTION 'تعديل السند المعتمد يتطلب صلاحية تعديل السندات المعتمدة';
END IF;
IF NULLIF(btrim(p_reason), '') IS NULL THEN
RAISE EXCEPTION 'يجب كتابة سبب التعديل';
END IF;
IF p_lines IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN
RAISE EXCEPTION 'يجب إضافة مادة واحدة على الأقل';
END IF;

FOR v_line IN
SELECT * FROM jsonb_to_recordset(p_lines) AS l(
item_id uuid, warehouse_id uuid, to_warehouse_id uuid,
department_id uuid, to_department_id uuid,
quantity numeric, quantity2 numeric, quantity3 numeric, notes text)
LOOP
v_n := v_n + 1;
v_wh := NULL; v_to_wh := NULL; v_dept := NULL; v_to_dept := NULL;

IF v_voucher.voucher_type IN ('receipt','issue','return','transfer_wh') THEN
v_wh := COALESCE(v_line.warehouse_id, p_warehouse_id);
END IF;
IF v_voucher.voucher_type = 'transfer_wh' THEN
v_to_wh := COALESCE(v_line.to_warehouse_id, p_to_warehouse_id);
END IF;
IF v_voucher.voucher_type IN ('issue','return','transfer_dept') THEN
v_dept := COALESCE(v_line.department_id, p_department_id);
END IF;
IF v_voucher.voucher_type = 'transfer_dept' THEN
v_to_dept := COALESCE(v_line.to_department_id, p_to_department_id);
END IF;

IF v_line.item_id IS NULL THEN
RAISE EXCEPTION 'يجب اختيار المادة في السطر %', v_n;
END IF;
IF v_line.quantity IS NULL OR v_line.quantity <= 0 THEN
RAISE EXCEPTION 'الكمية في السطر % يجب أن تكون أكبر من صفر', v_n;
END IF;
IF v_line.quantity <> trunc(v_line.quantity) THEN
RAISE EXCEPTION 'الكمية في السطر % يجب أن تكون عدداً صحيحاً بدون كسور', v_n;
END IF;
IF COALESCE(v_line.quantity2, 0) < 0 OR COALESCE(v_line.quantity3, 0) < 0 THEN
RAISE EXCEPTION 'الكميات الإضافية في السطر % لا يمكن أن تكون سالبة', v_n;
END IF;
IF COALESCE(v_line.quantity2, 0) <> trunc(COALESCE(v_line.quantity2, 0)) OR COALESCE(v_line.quantity3, 0) <> trunc(COALESCE(v_line.quantity3, 0)) THEN
RAISE EXCEPTION 'الكميات الإضافية في السطر % يجب أن تكون أعداداً صحيحة', v_n;
END IF;
IF v_wh IS NULL AND v_voucher.voucher_type IN ('receipt','issue','return','transfer_wh') THEN
RAISE EXCEPTION 'يجب تحديد المستودع في السطر %', v_n;
END IF;
IF v_voucher.voucher_type = 'transfer_wh' AND v_to_wh IS NULL THEN
RAISE EXCEPTION 'يجب تحديد المستودع المستلم في السطر %', v_n;
END IF;
IF v_voucher.voucher_type = 'transfer_wh' AND v_to_wh = v_wh THEN
RAISE EXCEPTION 'لا يمكن التحويل إلى المستودع نفسه في السطر %', v_n;
END IF;
IF v_dept IS NULL AND v_voucher.voucher_type IN ('issue','return','transfer_dept') THEN
RAISE EXCEPTION 'يجب تحديد القسم في السطر %', v_n;
END IF;
IF v_voucher.voucher_type = 'transfer_dept' AND v_to_dept IS NULL THEN
RAISE EXCEPTION 'يجب تحديد القسم المستلم في السطر %', v_n;
END IF;
IF v_voucher.voucher_type = 'transfer_dept' AND v_to_dept = v_dept THEN
RAISE EXCEPTION 'لا يمكن التحويل إلى القسم نفسه في السطر %', v_n;
END IF;

v_resolved := v_resolved || jsonb_build_array(jsonb_build_object(
'line_no', v_n,
'item_id', v_line.item_id,
'warehouse_id', v_wh,
'to_warehouse_id', v_to_wh,
'department_id', v_dept,
'to_department_id', v_to_dept,
'quantity', v_line.quantity,
'quantity2', v_line.quantity2,
'quantity3', v_line.quantity3,
'notes', NULLIF(btrim(v_line.notes), '')
));
END LOOP;

v_old_header := voucher_header_snapshot(v_voucher);
v_old_lines := voucher_lines_snapshot(p_voucher_id);

SELECT array_agg(k ORDER BY k) INTO v_keys FROM (
SELECT 'w:' || item_id || ':' || warehouse_id AS k FROM transactions WHERE voucher_id = p_voucher_id AND warehouse_id IS NOT NULL
UNION SELECT 'w:' || item_id || ':' || to_warehouse_id FROM transactions WHERE voucher_id = p_voucher_id AND to_warehouse_id IS NOT NULL
UNION SELECT 'd:' || item_id || ':' || department_id FROM transactions WHERE voucher_id = p_voucher_id AND department_id IS NOT NULL
UNION SELECT 'd:' || item_id || ':' || to_department_id FROM transactions WHERE voucher_id = p_voucher_id AND to_department_id IS NOT NULL
UNION SELECT 'w:' || (r->>'item_id') || ':' || (r->>'warehouse_id') FROM jsonb_array_elements(v_resolved) r WHERE r->>'warehouse_id' IS NOT NULL
UNION SELECT 'w:' || (r->>'item_id') || ':' || (r->>'to_warehouse_id') FROM jsonb_array_elements(v_resolved) r WHERE r->>'to_warehouse_id' IS NOT NULL
UNION SELECT 'd:' || (r->>'item_id') || ':' || (r->>'department_id') FROM jsonb_array_elements(v_resolved) r WHERE r->>'department_id' IS NOT NULL
UNION SELECT 'd:' || (r->>'item_id') || ':' || (r->>'to_department_id') FROM jsonb_array_elements(v_resolved) r WHERE r->>'to_department_id' IS NOT NULL
) s;
IF v_keys IS NOT NULL THEN
FOREACH v_k IN ARRAY v_keys LOOP
PERFORM pg_advisory_xact_lock(hashtextextended(v_k, 0));
END LOOP;
END IF;

DELETE FROM transactions WHERE voucher_id = p_voucher_id;

INSERT INTO transactions (transaction_number, transaction_type, item_id, warehouse_id, department_id,
to_warehouse_id, to_department_id, quantity, quantity2, quantity3, date, notes, status, voucher_id, line_no)
SELECT v_voucher.voucher_number, v_voucher.voucher_type, (r->>'item_id')::uuid, (r->>'warehouse_id')::uuid,
(r->>'department_id')::uuid, (r->>'to_warehouse_id')::uuid, (r->>'to_department_id')::uuid,
(r->>'quantity')::numeric, (r->>'quantity2')::numeric, (r->>'quantity3')::numeric,
v_voucher.voucher_date, r->>'notes', v_voucher.status, p_voucher_id, (r->>'line_no')::integer
FROM jsonb_array_elements(v_resolved) r;

UPDATE vouchers SET
warehouse_id = p_warehouse_id,
to_warehouse_id = p_to_warehouse_id,
department_id = p_department_id,
to_department_id = p_to_department_id,
notes = NULLIF(btrim(p_notes), '')
WHERE id = p_voucher_id;

IF v_voucher.status = 'approved' THEN
PERFORM assert_voucher_stock_not_negative(p_voucher_id);
END IF;

SELECT * INTO v_after FROM vouchers WHERE id = p_voucher_id;
v_new_header := voucher_header_snapshot(v_after);
v_new_lines := voucher_lines_snapshot(p_voucher_id);

SELECT full_name, username INTO v_actor_name, v_actor_username FROM app_users WHERE id = p_user_id;

INSERT INTO audit_log (user_name, action, module, record_id, old_data, new_data, description)
VALUES (
COALESCE(v_actor_name, ''), 'edit', 'transactions', p_voucher_id::text,
v_old_header || jsonb_build_object('lines', v_old_lines, 'schema_version', 2),
v_new_header || jsonb_build_object(
'lines', v_new_lines,
'schema_version', 2,
'reason', btrim(p_reason),
'editor_id', p_user_id,
'editor_username', v_actor_username,
'editor_name', v_actor_name),
'تعديل السند ' || v_voucher.voucher_number || ' - ' || btrim(p_reason)
);
END;
$function$;

ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_quantity_positive_integer;
ALTER TABLE public.transactions ADD CONSTRAINT transactions_quantity_positive_integer CHECK (
quantity > 0 AND quantity = trunc(quantity)
AND (quantity2 IS NULL OR (quantity2 >= 0 AND quantity2 = trunc(quantity2)))
AND (quantity3 IS NULL OR (quantity3 >= 0 AND quantity3 = trunc(quantity3)))
);
