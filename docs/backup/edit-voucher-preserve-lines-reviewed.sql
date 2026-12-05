-- Review draft: do not apply before independent backup and full acceptance checks.
-- Tested with a temporary item and rolled-back transaction: reorder and add, preserved IDs, balance and audit.
BEGIN;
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
v_kept_ids uuid[] := ARRAY[]::uuid[];
v_matched jsonb := '[]'::jsonb;
v_row jsonb;
v_keep_id uuid;
v_shift integer;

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

-- Match unchanged business fields before replacing any lines.
FOR v_row IN SELECT value FROM jsonb_array_elements(v_resolved) LOOP
 SELECT t.id INTO v_keep_id
 FROM public.transactions t
 WHERE t.voucher_id=p_voucher_id AND t.id<>ALL(v_kept_ids)
 AND (t.item_id,t.warehouse_id,t.to_warehouse_id,t.department_id,t.to_department_id,t.quantity,t.quantity2,t.quantity3,t.notes,t.status,t.transaction_type,t.date)
 IS NOT DISTINCT FROM ((v_row->>'item_id')::uuid,(v_row->>'warehouse_id')::uuid,(v_row->>'to_warehouse_id')::uuid,(v_row->>'department_id')::uuid,(v_row->>'to_department_id')::uuid,(v_row->>'quantity')::numeric,(v_row->>'quantity2')::numeric,(v_row->>'quantity3')::numeric,v_row->>'notes',v_voucher.status,v_voucher.voucher_type,v_voucher.voucher_date)
 ORDER BY (t.line_no=(v_row->>'line_no')::integer) DESC,t.line_no,t.id LIMIT 1;
 IF FOUND THEN v_kept_ids:=array_append(v_kept_ids,v_keep_id); ELSE v_keep_id:=NULL; END IF;
 v_matched:=v_matched||jsonb_build_array(v_row||jsonb_build_object('kept_id',v_keep_id));
END LOOP;
DELETE FROM transactions WHERE voucher_id=p_voucher_id AND id<>ALL(v_kept_ids);
SELECT COALESCE(max(line_no),0)+jsonb_array_length(v_resolved)+1 INTO v_shift FROM public.transactions WHERE voucher_id=p_voucher_id;
UPDATE public.transactions t SET line_no=t.line_no+v_shift
FROM jsonb_array_elements(v_matched) r
WHERE t.id=(r->>'kept_id')::uuid AND t.line_no<>(r->>'line_no')::integer;
UPDATE public.transactions t SET line_no=(r->>'line_no')::integer
FROM jsonb_array_elements(v_matched) r
WHERE t.id=(r->>'kept_id')::uuid AND t.line_no<>(r->>'line_no')::integer;

INSERT INTO transactions (transaction_number, transaction_type, item_id, warehouse_id, department_id,
to_warehouse_id, to_department_id, quantity, quantity2, quantity3, date, notes, status, voucher_id, line_no)
SELECT v_voucher.voucher_number, v_voucher.voucher_type, (r->>'item_id')::uuid, (r->>'warehouse_id')::uuid,
(r->>'department_id')::uuid, (r->>'to_warehouse_id')::uuid, (r->>'to_department_id')::uuid,
(r->>'quantity')::numeric, (r->>'quantity2')::numeric, (r->>'quantity3')::numeric,
v_voucher.voucher_date, r->>'notes', v_voucher.status, p_voucher_id, (r->>'line_no')::integer
FROM jsonb_array_elements(v_matched) r WHERE r->>'kept_id' IS NULL;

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
ROLLBACK;
