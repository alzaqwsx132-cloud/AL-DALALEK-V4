-- Apply with the companion client, after a verified restorable backup.
BEGIN;

ALTER TABLE public.vouchers ADD COLUMN edit_revision integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS inventory_count_id uuid;
-- All voucher changes which can invalidate an open edit form advance its revision.
CREATE FUNCTION public.bump_voucher_status_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN NEW.edit_revision:=OLD.edit_revision+1; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bump_voucher_status_revision BEFORE UPDATE OF status ON public.vouchers
FOR EACH ROW EXECUTE FUNCTION public.bump_voucher_status_revision();

CREATE OR REPLACE FUNCTION public.inventory_permission(p_module text, p_action text, p_type text DEFAULT NULL)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(public.user_can(public.current_app_user_id(), p_module, p_action, p_type), false);
$$;
REVOKE ALL ON FUNCTION public.inventory_permission(text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventory_permission(text,text,text) TO authenticated;

CREATE FUNCTION public.strict_voucher_lines(p_lines jsonb,p_voucher_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=''
AS $$
DECLARE line jsonb; result jsonb := '[]'; prior public.transactions%ROWTYPE; seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines)=0 THEN
    RAISE EXCEPTION 'يجب إضافة مادة واحدة على الأقل';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    IF COALESCE(line->>'quantity','') !~ '^[0-9]+$' OR (line->>'quantity')::numeric NOT BETWEEN 1 AND 999999999999 THEN
      RAISE EXCEPTION 'الكمية يجب أن تكون عدداً صحيحاً موجباً دون كسور';
    END IF;
    IF p_voucher_id IS NOT NULL AND line->>'previous_line_id' IS NOT NULL THEN
      SELECT * INTO prior FROM public.transactions
      WHERE voucher_id=p_voucher_id AND id=(line->>'previous_line_id')::uuid AND item_id=(line->>'item_id')::uuid;
      IF NOT FOUND OR prior.id=ANY(seen) THEN RAISE EXCEPTION 'تعذر مطابقة سطر السند السابق'; END IF;
      seen:=array_append(seen,prior.id);
      line:=line || jsonb_build_object('quantity2',prior.quantity2,'quantity3',prior.quantity3);
    END IF;
    result:=result||jsonb_build_array(line);
  END LOOP;
  RETURN result;
END;
$$;

ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_quantity_positive_integer;
CREATE FUNCTION public.guard_voucher_integer_quantities() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.quantity NOT BETWEEN 1 AND 999999999999 OR NEW.quantity<>trunc(NEW.quantity)
    OR (NEW.quantity2 IS NOT NULL AND (NEW.quantity2 NOT BETWEEN 0 AND 999999999999 OR NEW.quantity2<>trunc(NEW.quantity2)))
    OR (NEW.quantity3 IS NOT NULL AND (NEW.quantity3 NOT BETWEEN 0 AND 999999999999 OR NEW.quantity3<>trunc(NEW.quantity3))) THEN
    RAISE EXCEPTION 'كميات السند الجديدة يجب أن تكون أعداداً صحيحة' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_voucher_integer_quantities
BEFORE INSERT OR UPDATE OF quantity, quantity2, quantity3 ON public.transactions
FOR EACH ROW EXECUTE FUNCTION public.guard_voucher_integer_quantities();

CREATE TABLE public.voucher_number_sequences (
  voucher_type text NOT NULL CHECK (voucher_type IN ('receipt','issue','return','transfer_wh','transfer_dept')),
  voucher_year integer NOT NULL CHECK (voucher_year BETWEEN 1900 AND 9999),
  prefix text NOT NULL CHECK (prefix ~ '^[A-Z0-9][A-Z0-9_-]{0,15}$'),
  start_number bigint NOT NULL CHECK (start_number BETWEEN 1 AND 999999999),
  next_number bigint NOT NULL CHECK (next_number BETWEEN 1 AND 1000000000),
  PRIMARY KEY (voucher_type,voucher_year),
  UNIQUE (voucher_year,prefix)
);
ALTER TABLE public.voucher_number_sequences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voucher_number_sequences FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.default_voucher_prefix(p_type text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_type WHEN 'receipt' THEN 'IN' WHEN 'issue' THEN 'OUT' WHEN 'return' THEN 'RET'
    WHEN 'transfer_wh' THEN 'WH' WHEN 'transfer_dept' THEN 'DEP' END;
$$;

CREATE FUNCTION public.next_inventory_voucher_number(p_type text,p_date date) RETURNS text
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_year integer := extract(year FROM p_date);
  v_prefix text;
  v_sequence bigint;
  v_number text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('dalalek:voucher-numbering',0));
  INSERT INTO public.voucher_number_sequences(voucher_type,voucher_year,prefix,start_number,next_number)
  VALUES(p_type,v_year,public.default_voucher_prefix(p_type),1,1)
  ON CONFLICT(voucher_type,voucher_year) DO NOTHING;
  LOOP
    UPDATE public.voucher_number_sequences SET next_number=next_number+1
    WHERE voucher_type=p_type AND voucher_year=v_year AND next_number<=999999999
    RETURNING prefix,next_number-1 INTO v_prefix,v_sequence;
    IF NOT FOUND THEN RAISE EXCEPTION 'نفد تسلسل هذا النوع لهذه السنة'; END IF;
    v_number:=v_prefix||'-'||v_year||'-'||lpad(v_sequence::text,greatest(5,length(v_sequence::text)),'0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.vouchers WHERE voucher_number=v_number);
  END LOOP;
  RETURN v_number;
END;
$$;

CREATE OR REPLACE FUNCTION public.voucher_header_snapshot(p_voucher public.vouchers)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = ''
AS $$
SELECT to_jsonb(p_voucher) || jsonb_build_object(
  'warehouse_name', (SELECT name FROM public.warehouses WHERE id=p_voucher.warehouse_id),
  'to_warehouse_name', (SELECT name FROM public.warehouses WHERE id=p_voucher.to_warehouse_id),
  'department_name', (SELECT name FROM public.departments WHERE id=p_voucher.department_id),
  'to_department_name', (SELECT name FROM public.departments WHERE id=p_voucher.to_department_id),
  'created_by_name', (SELECT full_name FROM public.app_users WHERE id=p_voucher.created_by),
  'approved_by_name', (SELECT full_name FROM public.app_users WHERE id=p_voucher.approved_by),
  'cancelled_by_name', (SELECT full_name FROM public.app_users WHERE id=p_voucher.cancelled_by));
$$;

CREATE OR REPLACE FUNCTION public.voucher_lines_snapshot(p_voucher_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = ''
AS $$
SELECT COALESCE(jsonb_agg(to_jsonb(t) || jsonb_build_object(
  'item_code',i.code,'item_name',i.name,'unit',i.unit,
  'warehouse_name',w.name,'to_warehouse_name',tw.name,
  'department_name',d.name,'to_department_name',td.name) ORDER BY t.line_no),'[]'::jsonb)
FROM public.transactions t
LEFT JOIN public.items i ON i.id=t.item_id
LEFT JOIN public.warehouses w ON w.id=t.warehouse_id
LEFT JOIN public.warehouses tw ON tw.id=t.to_warehouse_id
LEFT JOIN public.departments d ON d.id=t.department_id
LEFT JOIN public.departments td ON td.id=t.to_department_id
WHERE t.voucher_id=p_voucher_id;
$$;
CREATE OR REPLACE FUNCTION public.create_voucher(p_user_id uuid, p_request_id uuid, p_voucher_type text, p_voucher_date date, p_warehouse_id uuid, p_to_warehouse_id uuid, p_department_id uuid, p_to_department_id uuid, p_notes text, p_lines jsonb, p_approve boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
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
IF auth.uid() IS NOT NULL AND public.current_app_user_id() IS DISTINCT FROM p_user_id THEN
RAISE EXCEPTION 'جلسة المستخدم غير مطابقة' USING ERRCODE='42501';
END IF;
IF p_request_id IS NOT NULL THEN
PERFORM pg_advisory_xact_lock(hashtextextended('voucher-request:' || p_request_id, 0));
SELECT id INTO v_existing FROM vouchers WHERE request_id = p_request_id AND created_by = p_user_id;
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

v_number := public.next_inventory_voucher_number(p_voucher_type, p_voucher_date);

INSERT INTO vouchers (id, voucher_number, request_id, voucher_type, voucher_date, status,
warehouse_id, to_warehouse_id, department_id, to_department_id, notes, created_by)
VALUES (v_voucher_id, v_number, p_request_id, p_voucher_type, p_voucher_date, 'draft',
p_warehouse_id, p_to_warehouse_id, p_department_id, p_to_department_id,
NULLIF(btrim(p_notes), ''), p_user_id);

FOR v_line IN
SELECT * FROM jsonb_to_recordset(public.strict_voucher_lines(p_lines)) AS l(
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
INSERT INTO public.audit_log(user_name,action,module,record_id,description)
SELECT full_name,'create','transactions',v_voucher_id::text,'إضافة السند '||v_number
FROM public.app_users WHERE id=p_user_id;

RETURN v_voucher_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.edit_voucher(p_user_id uuid, p_voucher_id uuid, p_warehouse_id uuid, p_to_warehouse_id uuid, p_department_id uuid, p_to_department_id uuid, p_notes text, p_lines jsonb, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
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
IF auth.uid() IS NOT NULL AND public.current_app_user_id() IS DISTINCT FROM p_user_id THEN
RAISE EXCEPTION 'جلسة المستخدم غير مطابقة' USING ERRCODE='42501';
END IF;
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
IF EXISTS (SELECT 1 FROM transactions WHERE voucher_id=p_voucher_id
  AND (quantity <> trunc(quantity) OR quantity2 <> trunc(quantity2) OR quantity3 <> trunc(quantity3))) THEN
RAISE EXCEPTION 'يحتوي السند على كمية تاريخية كسرية. راجع القيم الأصلية قبل أي تعديل.';
END IF;
IF NULLIF(btrim(p_reason), '') IS NULL THEN
RAISE EXCEPTION 'يجب كتابة سبب التعديل';
END IF;
IF p_lines IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN
RAISE EXCEPTION 'يجب إضافة مادة واحدة على الأقل';
END IF;

FOR v_line IN
SELECT * FROM jsonb_to_recordset(public.strict_voucher_lines(p_lines, p_voucher_id)) AS l(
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
notes = NULLIF(btrim(p_notes), ''), edit_revision = edit_revision + 1
WHERE id = p_voucher_id;

IF v_voucher.status = 'approved' THEN
PERFORM assert_voucher_stock_not_negative(p_voucher_id);
IF EXISTS (
  SELECT 1 FROM warehouse_stock_balances b WHERE b.balance < 0 AND
    ('w:' || b.item_id || ':' || b.warehouse_id) = ANY(v_keys)
) OR EXISTS (
  SELECT 1 FROM department_stock_balances b WHERE b.balance < 0 AND
    ('d:' || b.item_id || ':' || b.department_id) = ANY(v_keys)
) THEN RAISE EXCEPTION 'تعديل السند يجعل رصيد أحد المواقع السابقة سالباً'; END IF;
END IF;

SELECT * INTO v_after FROM vouchers WHERE id = p_voucher_id;
v_new_header := voucher_header_snapshot(v_after);
v_new_lines := voucher_lines_snapshot(p_voucher_id);

SELECT full_name, username INTO v_actor_name, v_actor_username FROM app_users WHERE id = p_user_id;

INSERT INTO audit_log (user_name, action, module, record_id, old_data, new_data, description, created_at)
VALUES (
COALESCE(v_actor_name, ''), 'edit', 'transactions', p_voucher_id::text,
v_old_header || jsonb_build_object('lines', v_old_lines, 'schema_version', 3),
v_new_header || jsonb_build_object(
'lines', v_new_lines,
'schema_version', 3,
'reason', btrim(p_reason),
'editor_id', p_user_id,
'editor_username', v_actor_username,
'editor_name', v_actor_name),
'تعديل السند ' || v_voucher.voucher_number || ' - ' || btrim(p_reason), clock_timestamp()
);
END;
$function$;


CREATE TABLE public.voucher_edit_requests (
  request_id uuid PRIMARY KEY,
  voucher_id uuid NOT NULL REFERENCES public.vouchers(id),
  actor_id uuid NOT NULL,
  payload jsonb NOT NULL
);
ALTER TABLE public.voucher_edit_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voucher_edit_requests FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.edit_inventory_voucher(
  p_voucher_id uuid, p_expected_revision integer, p_request_id uuid,
  p_warehouse_id uuid, p_to_warehouse_id uuid, p_department_id uuid,
  p_to_department_id uuid, p_notes text, p_lines jsonb, p_reason text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor uuid := public.require_app_user_id();
  v_revision integer;
  v_previous public.voucher_edit_requests%ROWTYPE;
  v_payload jsonb := jsonb_build_array(p_expected_revision,p_warehouse_id,p_to_warehouse_id,p_department_id,p_to_department_id,p_notes,p_lines,p_reason);
BEGIN
  IF p_request_id IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'معرّف الطلب وإصدار السند مطلوبان';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('voucher-edit:'||p_request_id,0));
  SELECT * INTO v_previous FROM public.voucher_edit_requests WHERE request_id=p_request_id;
  IF FOUND THEN
    IF v_previous.actor_id=v_actor AND v_previous.voucher_id=p_voucher_id AND v_previous.payload=v_payload THEN RETURN; END IF;
    RAISE EXCEPTION 'معرّف الطلب مستخدم مسبقاً';
  END IF;
  SELECT edit_revision INTO v_revision FROM public.vouchers WHERE id=p_voucher_id FOR UPDATE;
  IF NOT FOUND OR v_revision<>p_expected_revision THEN
    RAISE EXCEPTION 'تغير السند بعد فتحه. أعد فتحه قبل حفظ التعديل.';
  END IF;
  PERFORM public.edit_voucher(v_actor,p_voucher_id,p_warehouse_id,p_to_warehouse_id,p_department_id,
    p_to_department_id,p_notes,p_lines,p_reason);
  INSERT INTO public.voucher_edit_requests VALUES(p_request_id,p_voucher_id,v_actor,v_payload);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.edit_inventory_voucher(uuid,integer,uuid,uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_inventory_voucher(uuid,integer,uuid,uuid,uuid,uuid,uuid,text,jsonb,text) TO authenticated;
REVOKE EXECUTE ON FUNCTION
  public.strict_voucher_lines(jsonb,uuid),public.guard_voucher_integer_quantities(),public.bump_voucher_status_revision(),
  public.next_inventory_voucher_number(text,date),public.default_voucher_prefix(text),
  public.voucher_header_snapshot(public.vouchers),public.voucher_lines_snapshot(uuid)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_voucher(uuid,text,date,uuid,uuid,uuid,uuid,text,jsonb,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_voucher(p_voucher_id uuid,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor uuid := public.require_app_user_id();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.app_users WHERE id=v_actor AND role='admin' AND is_active) THEN
    RAISE EXCEPTION 'إلغاء السند متاح لمدير النظام فقط' USING ERRCODE='42501';
  END IF;
  PERFORM public.cancel_voucher(v_actor,p_voucher_id,p_reason);
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_voucher(p_voucher_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=''
AS $$ SELECT public.approve_voucher(public.require_app_user_id(),p_voucher_id); $$;
-- Preserve miscellaneous client audit paths while reserving voucher edits for the transaction RPC.
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_voucher_edits_from_rpc ON public.audit_log AS RESTRICTIVE
FOR INSERT TO anon,authenticated
WITH CHECK (NOT (module='transactions' AND action='edit'));
COMMIT;
