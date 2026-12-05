CREATE OR REPLACE FUNCTION public.edit_voucher(
  p_user_id uuid,
  p_voucher_id uuid,
  p_warehouse_id uuid,
  p_to_warehouse_id uuid,
  p_department_id uuid,
  p_to_department_id uuid,
  p_notes text,
  p_lines jsonb,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_voucher vouchers%ROWTYPE;
  v_line record;
  v_n integer := 0;
  v_wh uuid;
  v_to_wh uuid;
  v_dept uuid;
  v_to_dept uuid;
  v_resolved jsonb := '[]'::jsonb;
  v_keys text[];
  v_k text;
  v_old jsonb;
  v_actor_name text;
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
  IF v_voucher.status = 'approved' AND NOT user_can(p_user_id, 'transactions', 'approve', v_voucher.voucher_type) THEN
    RAISE EXCEPTION 'تعديل السند المعتمد يتطلب صلاحية الاعتماد';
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
    IF COALESCE(v_line.quantity2, 0) < 0 OR COALESCE(v_line.quantity3, 0) < 0 THEN
      RAISE EXCEPTION 'الكميات الإضافية في السطر % لا يمكن أن تكون سالبة', v_n;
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

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'line_no', t.line_no, 'item_id', t.item_id, 'warehouse_id', t.warehouse_id,
      'to_warehouse_id', t.to_warehouse_id, 'department_id', t.department_id,
      'to_department_id', t.to_department_id, 'quantity', t.quantity,
      'quantity2', t.quantity2, 'quantity3', t.quantity3, 'notes', t.notes,
      'status', t.status) ORDER BY t.line_no), '[]'::jsonb)
    INTO v_old
    FROM transactions t WHERE t.voucher_id = p_voucher_id;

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

  SELECT full_name INTO v_actor_name FROM app_users WHERE id = p_user_id;
  INSERT INTO audit_log (user_name, action, module, record_id, old_data, new_data, description)
  VALUES (
    COALESCE(v_actor_name, ''), 'edit', 'transactions', p_voucher_id::text,
    jsonb_build_object('warehouse_id', v_voucher.warehouse_id, 'to_warehouse_id', v_voucher.to_warehouse_id,
      'department_id', v_voucher.department_id, 'to_department_id', v_voucher.to_department_id,
      'notes', v_voucher.notes, 'lines', v_old),
    jsonb_build_object('warehouse_id', p_warehouse_id, 'to_warehouse_id', p_to_warehouse_id,
      'department_id', p_department_id, 'to_department_id', p_to_department_id,
      'notes', NULLIF(btrim(p_notes), ''), 'lines', v_resolved),
    'تعديل السند ' || v_voucher.voucher_number || ' - ' || btrim(p_reason)
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.edit_voucher(uuid, uuid, uuid, uuid, uuid, uuid, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.edit_voucher(uuid, uuid, uuid, uuid, uuid, uuid, text, jsonb, text) TO anon, authenticated;
