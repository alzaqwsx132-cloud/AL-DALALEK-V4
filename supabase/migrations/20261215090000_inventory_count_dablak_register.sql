BEGIN;

CREATE TABLE public.inventory_count_dablak_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id uuid NOT NULL,
  item_id uuid NOT NULL,
  dablak_number text NOT NULL CHECK (dablak_number ~ '^[0-9٠-٩۰-۹]{1,100}$'),
  dablak_key numeric NOT NULL,
  serial_from text NOT NULL CHECK (serial_from ~ '^[0-9٠-٩۰-۹]{1,100}$'),
  serial_to text NOT NULL CHECK (serial_to ~ '^[0-9٠-٩۰-۹]{1,100}$'),
  serial_from_key numeric NOT NULL,
  serial_to_key numeric NOT NULL,
  created_by uuid REFERENCES public.app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_count_dablak_line_fk
    FOREIGN KEY (count_id,item_id)
    REFERENCES public.inventory_count_lines(count_id,item_id) ON DELETE RESTRICT,
  CONSTRAINT inventory_count_dablak_number_unique
    UNIQUE (count_id,item_id,dablak_key),
  CONSTRAINT inventory_count_dablak_serial_order
    CHECK (serial_to_key >= serial_from_key)
);

CREATE INDEX inventory_count_dablak_lines_lookup
  ON public.inventory_count_dablak_lines(count_id,item_id,dablak_key);

ALTER TABLE public.inventory_count_dablak_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_count_dablak_lines FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.inventory_count_dablak_lines TO authenticated;
DROP POLICY IF EXISTS inventory_count_dablak_lines_read ON public.inventory_count_dablak_lines;
CREATE POLICY inventory_count_dablak_lines_read ON public.inventory_count_dablak_lines
  FOR SELECT TO authenticated
  USING (public.current_app_user_id() IS NOT NULL
    AND public.inventory_permission('balances','view')
    AND EXISTS (SELECT 1 FROM public.inventory_counts c WHERE c.id=count_id));

CREATE FUNCTION inventory_internal.validate_inventory_count_dablak() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.count_id::text||':'||NEW.item_id::text,0));
  IF EXISTS (
    SELECT 1 FROM public.inventory_count_dablak_lines x
    WHERE x.count_id=NEW.count_id AND x.item_id=NEW.item_id AND x.id<>NEW.id
      AND numrange(x.serial_from_key,x.serial_to_key,'[]') &&
          numrange(NEW.serial_from_key,NEW.serial_to_key,'[]')
  ) THEN
    RAISE EXCEPTION 'مدى التسلسل يتداخل مع دبلك آخر للمادة نفسها في هذا الجرد.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION inventory_internal.validate_inventory_count_dablak() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER inventory_count_dablak_validate
  BEFORE INSERT OR UPDATE ON public.inventory_count_dablak_lines
  FOR EACH ROW EXECUTE FUNCTION inventory_internal.validate_inventory_count_dablak();

CREATE FUNCTION public.save_inventory_count_dablak(
  p_count_id uuid,p_item_id uuid,p_dablak_number text,p_serial_from text,p_serial_to text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=public.require_app_user_id(); v_count public.inventory_counts%ROWTYPE; v_id uuid;
BEGIN
  IF NOT (public.user_can(v_actor,'balances','edit') OR public.user_can(v_actor,'balances','add')) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تسجيل أرقام الدبالك في الجرد' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND OR v_count.status NOT IN ('draft','counting') THEN
    RAISE EXCEPTION 'لا يمكن تعديل أرقام الدبالك بعد إرسال الجرد أو إغلاقه';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_count_lines WHERE count_id=p_count_id AND item_id=p_item_id) THEN
    RAISE EXCEPTION 'المادة غير موجودة في جلسة الجرد';
  END IF;
  IF COALESCE(p_dablak_number,'') !~ '^[0-9٠-٩۰-۹]{1,100}$'
     OR COALESCE(p_serial_from,'') !~ '^[0-9٠-٩۰-۹]{1,100}$'
     OR COALESCE(p_serial_to,'') !~ '^[0-9٠-٩۰-۹]{1,100}$' THEN
    RAISE EXCEPTION 'أدخل رقم الدبلك وبداية التسلسل ونهايته بالأرقام فقط';
  END IF;
  IF inventory_internal.dablak_numeric(p_serial_to)<inventory_internal.dablak_numeric(p_serial_from) THEN
    RAISE EXCEPTION 'نهاية التسلسل يجب أن تساوي بدايته أو تكون أكبر منها';
  END IF;
  IF EXISTS (SELECT 1 FROM inventory_internal.dablak_rows r
      WHERE r.item_id=p_item_id AND r.bundle_key=inventory_internal.dablak_numeric(btrim(p_dablak_number)))
     AND NOT EXISTS (SELECT 1 FROM inventory_internal.dablak_positions p
      WHERE p.item_id=p_item_id AND p.bundle_key=inventory_internal.dablak_numeric(btrim(p_dablak_number))
        AND p.kind='warehouse' AND p.location=v_count.warehouse_id AND p.balance=1) THEN
    RAISE EXCEPTION 'الدبلك % مسجل في الحركات السابقة لكنه غير موجود كرصيد متاح في هذا المستودع.',btrim(p_dablak_number);
  END IF;
  INSERT INTO public.inventory_count_dablak_lines(
    count_id,item_id,dablak_number,dablak_key,serial_from,serial_to,
    serial_from_key,serial_to_key,created_by
  ) VALUES (
    p_count_id,p_item_id,btrim(p_dablak_number),inventory_internal.dablak_numeric(btrim(p_dablak_number)),
    btrim(p_serial_from),btrim(p_serial_to),inventory_internal.dablak_numeric(btrim(p_serial_from)),
    inventory_internal.dablak_numeric(btrim(p_serial_to)),v_actor
  ) RETURNING id INTO v_id;
  IF v_count.status='draft' THEN UPDATE public.inventory_counts SET status='counting' WHERE id=p_count_id; END IF;
  INSERT INTO public.audit_log(user_name,action,module,record_id,new_data,description)
  SELECT full_name,'add','inventory_counts',p_count_id::text,
    jsonb_build_object('item_id',p_item_id,'dablak_number',btrim(p_dablak_number),'serial_from',btrim(p_serial_from),'serial_to',btrim(p_serial_to)),
    'تسجيل دبلك موجود فعلياً أثناء الجرد';
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.delete_inventory_count_dablak(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=public.require_app_user_id(); v_row public.inventory_count_dablak_lines%ROWTYPE;
BEGIN
  IF NOT (public.user_can(v_actor,'balances','edit') OR public.user_can(v_actor,'balances','add')) THEN
    RAISE EXCEPTION 'لا تملك صلاحية حذف رقم دبلك من الجرد' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_row FROM public.inventory_count_dablak_lines WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'سجل الدبلك غير موجود'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_counts c WHERE c.id=v_row.count_id AND c.status IN ('draft','counting')) THEN
    RAISE EXCEPTION 'لا يمكن حذف أرقام الدبالك بعد إرسال الجرد';
  END IF;
  DELETE FROM public.inventory_count_dablak_lines WHERE id=p_id;
  INSERT INTO public.audit_log(user_name,action,module,record_id,old_data,description)
  SELECT full_name,'delete','inventory_counts',v_row.count_id::text,
    jsonb_build_object('item_id',v_row.item_id,'dablak_number',v_row.dablak_number,'serial_from',v_row.serial_from,'serial_to',v_row.serial_to),
    'حذف تسجيل دبلك من الجرد';
END;
$$;

CREATE FUNCTION public.app_save_inventory_count_dablak(
  p_token text,p_count_id uuid,p_item_id uuid,p_dablak_number text,p_serial_from text,p_serial_to text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=dalalek_stocktake.require_actor(p_token); v_count public.inventory_counts%ROWTYPE; v_id uuid;
BEGIN
  IF NOT (dalalek_stocktake.allowed(v_actor,'edit') OR dalalek_stocktake.allowed(v_actor,'add')) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تسجيل أرقام الدبالك في الجرد' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND OR v_count.status NOT IN ('draft','counting') THEN RAISE EXCEPTION 'لا يمكن تعديل أرقام الدبالك بعد إرسال الجرد أو إغلاقه'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_count_lines WHERE count_id=p_count_id AND item_id=p_item_id) THEN RAISE EXCEPTION 'المادة غير موجودة في جلسة الجرد'; END IF;
  IF COALESCE(p_dablak_number,'') !~ '^[0-9٠-٩۰-۹]{1,100}$'
     OR COALESCE(p_serial_from,'') !~ '^[0-9٠-٩۰-۹]{1,100}$'
     OR COALESCE(p_serial_to,'') !~ '^[0-9٠-٩۰-۹]{1,100}$' THEN RAISE EXCEPTION 'أدخل رقم الدبلك وبداية التسلسل ونهايته بالأرقام فقط'; END IF;
  IF inventory_internal.dablak_numeric(p_serial_to)<inventory_internal.dablak_numeric(p_serial_from) THEN RAISE EXCEPTION 'نهاية التسلسل يجب أن تساوي بدايته أو تكون أكبر منها'; END IF;

  IF EXISTS (SELECT 1 FROM inventory_internal.dablak_rows r
      WHERE r.item_id=p_item_id AND r.bundle_key=inventory_internal.dablak_numeric(btrim(p_dablak_number)))
     AND NOT EXISTS (SELECT 1 FROM inventory_internal.dablak_positions p
      WHERE p.item_id=p_item_id AND p.bundle_key=inventory_internal.dablak_numeric(btrim(p_dablak_number))
        AND p.kind='warehouse' AND p.location=v_count.warehouse_id AND p.balance=1) THEN
    RAISE EXCEPTION 'الدبلك % مسجل في الحركات السابقة لكنه غير موجود كرصيد متاح في هذا المستودع.',btrim(p_dablak_number);
  END IF;
  INSERT INTO public.inventory_count_dablak_lines(count_id,item_id,dablak_number,dablak_key,serial_from,serial_to,serial_from_key,serial_to_key,created_by)
  VALUES(p_count_id,p_item_id,btrim(p_dablak_number),inventory_internal.dablak_numeric(btrim(p_dablak_number)),
    btrim(p_serial_from),btrim(p_serial_to),inventory_internal.dablak_numeric(btrim(p_serial_from)),
    inventory_internal.dablak_numeric(btrim(p_serial_to)),v_actor) RETURNING id INTO v_id;
  IF v_count.status='draft' THEN UPDATE public.inventory_counts SET status='counting' WHERE id=p_count_id; END IF;
  INSERT INTO public.audit_log(user_name,action,module,record_id,new_data,description)
  SELECT full_name,'add','inventory_counts',p_count_id::text,
    jsonb_build_object('item_id',p_item_id,'dablak_number',btrim(p_dablak_number),'serial_from',btrim(p_serial_from),'serial_to',btrim(p_serial_to)),
    'تسجيل دبلك موجود فعلياً أثناء الجرد';
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.app_delete_inventory_count_dablak(p_token text,p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=dalalek_stocktake.require_actor(p_token); v_row public.inventory_count_dablak_lines%ROWTYPE;
BEGIN
  IF NOT (dalalek_stocktake.allowed(v_actor,'edit') OR dalalek_stocktake.allowed(v_actor,'add')) THEN RAISE EXCEPTION 'لا تملك صلاحية حذف رقم دبلك من الجرد' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_row FROM public.inventory_count_dablak_lines WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'سجل الدبلك غير موجود'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_counts c WHERE c.id=v_row.count_id AND c.status IN ('draft','counting')) THEN RAISE EXCEPTION 'لا يمكن حذف أرقام الدبالك بعد إرسال الجرد'; END IF;
  DELETE FROM public.inventory_count_dablak_lines WHERE id=p_id;
  INSERT INTO public.audit_log(user_name,action,module,record_id,old_data,description)
  SELECT full_name,'delete','inventory_counts',v_row.count_id::text,
    jsonb_build_object('item_id',v_row.item_id,'dablak_number',v_row.dablak_number,'serial_from',v_row.serial_from,'serial_to',v_row.serial_to),
    'حذف تسجيل دبلك من الجرد';
END;
$$;


CREATE FUNCTION inventory_internal.insert_inventory_count_dablak_batch(
  p_actor uuid,p_count_id uuid,p_item_id uuid,p_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $
DECLARE
  v_count public.inventory_counts%ROWTYPE;
  v_row jsonb;
  v_number text;
  v_from text;
  v_to text;
  v_dablak_key numeric;
  v_from_key numeric;
  v_to_key numeric;
  v_seen_dablak numeric[] := ARRAY[]::numeric[];
  v_id uuid;
  v_result jsonb := '[]'::jsonb;
  v_added integer := 0;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'بيانات الدفعة غير صحيحة.';
  END IF;
  IF jsonb_array_length(p_rows)<2 THEN
    RAISE EXCEPTION 'الإدخال بالجملة يبدأ من دبلكين على الأقل.';
  END IF;
  IF jsonb_array_length(p_rows)>5000 THEN
    RAISE EXCEPTION 'الحد الأقصى للدفعة 5000 دبلك.';
  END IF;

  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND OR v_count.status NOT IN ('draft','counting') THEN
    RAISE EXCEPTION 'لا يمكن تعديل أرقام الدبالك بعد إرسال الجرد أو إغلاقه';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.inventory_count_lines
    WHERE count_id=p_count_id AND item_id=p_item_id
  ) THEN
    RAISE EXCEPTION 'المادة غير موجودة في جلسة الجرد';
  END IF;

  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows)
  LOOP
    v_number := btrim(coalesce(v_row->>'dablak_number',''));
    v_from := btrim(coalesce(v_row->>'serial_from',''));
    v_to := btrim(coalesce(v_row->>'serial_to',''));

    IF v_number !~ '^[0-9٠-٩۰-۹]{1,100}
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT dalalek_stocktake.allowed(actor,'view') THEN RAISE EXCEPTION 'لا تملك صلاحية عرض الجرد' USING ERRCODE='42501'; END IF;
  RETURN COALESCE((SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
    'warehouse',(SELECT jsonb_build_object('name',w.name) FROM public.warehouses w WHERE w.id=c.warehouse_id),
    'adjustment',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'voucher_number',v.voucher_number))
      FROM public.vouchers v WHERE v.inventory_count_id=c.id),'[]'::jsonb),
    'lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'count_id',l.count_id,'item_id',l.item_id,
      'expected_quantity',l.expected_quantity,'counted_quantity',l.counted_quantity,'base_unit',l.base_unit,'notes',l.notes,
      'item',jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'unit',i.unit),
      'dablak_lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',d.id,'dablak_number',d.dablak_number,
        'serial_from',d.serial_from,'serial_to',d.serial_to) ORDER BY d.dablak_key)
        FROM public.inventory_count_dablak_lines d WHERE d.count_id=l.count_id AND d.item_id=l.item_id),'[]'::jsonb))
      ORDER BY i.name)
      FROM public.inventory_count_lines l JOIN public.items i ON i.id=l.item_id WHERE l.count_id=c.id),'[]'::jsonb))
    ORDER BY c.created_at DESC) FROM (
      SELECT id,warehouse_id,scope,status,count_date,notes,created_at,approved_at
      FROM public.inventory_counts ORDER BY created_at DESC LIMIT 200
    ) c),'[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.save_inventory_count_dablak_batch(uuid,uuid,jsonb),
  public.app_save_inventory_count_dablak_batch(text,uuid,uuid,jsonb),
  public.read_stocktake_counts(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.save_inventory_count_dablak_batch(uuid,uuid,jsonb),
  public.app_save_inventory_count_dablak_batch(text,uuid,uuid,jsonb),
  public.read_stocktake_counts(text)
  TO anon,authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;

       OR v_from !~ '^[0-9٠-٩۰-۹]{1,100}
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT dalalek_stocktake.allowed(actor,'view') THEN RAISE EXCEPTION 'لا تملك صلاحية عرض الجرد' USING ERRCODE='42501'; END IF;
  RETURN COALESCE((SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
    'warehouse',(SELECT jsonb_build_object('name',w.name) FROM public.warehouses w WHERE w.id=c.warehouse_id),
    'adjustment',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'voucher_number',v.voucher_number))
      FROM public.vouchers v WHERE v.inventory_count_id=c.id),'[]'::jsonb),
    'lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'count_id',l.count_id,'item_id',l.item_id,
      'expected_quantity',l.expected_quantity,'counted_quantity',l.counted_quantity,'base_unit',l.base_unit,'notes',l.notes,
      'item',jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'unit',i.unit),
      'dablak_lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',d.id,'dablak_number',d.dablak_number,
        'serial_from',d.serial_from,'serial_to',d.serial_to) ORDER BY d.dablak_key)
        FROM public.inventory_count_dablak_lines d WHERE d.count_id=l.count_id AND d.item_id=l.item_id),'[]'::jsonb))
      ORDER BY i.name)
      FROM public.inventory_count_lines l JOIN public.items i ON i.id=l.item_id WHERE l.count_id=c.id),'[]'::jsonb))
    ORDER BY c.created_at DESC) FROM (
      SELECT id,warehouse_id,scope,status,count_date,notes,created_at,approved_at
      FROM public.inventory_counts ORDER BY created_at DESC LIMIT 200
    ) c),'[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.read_stocktake_counts(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.read_stocktake_counts(text)
  TO anon,authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;

       OR v_to !~ '^[0-9٠-٩۰-۹]{1,100}
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT dalalek_stocktake.allowed(actor,'view') THEN RAISE EXCEPTION 'لا تملك صلاحية عرض الجرد' USING ERRCODE='42501'; END IF;
  RETURN COALESCE((SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
    'warehouse',(SELECT jsonb_build_object('name',w.name) FROM public.warehouses w WHERE w.id=c.warehouse_id),
    'adjustment',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'voucher_number',v.voucher_number))
      FROM public.vouchers v WHERE v.inventory_count_id=c.id),'[]'::jsonb),
    'lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'count_id',l.count_id,'item_id',l.item_id,
      'expected_quantity',l.expected_quantity,'counted_quantity',l.counted_quantity,'base_unit',l.base_unit,'notes',l.notes,
      'item',jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'unit',i.unit),
      'dablak_lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',d.id,'dablak_number',d.dablak_number,
        'serial_from',d.serial_from,'serial_to',d.serial_to) ORDER BY d.dablak_key)
        FROM public.inventory_count_dablak_lines d WHERE d.count_id=l.count_id AND d.item_id=l.item_id),'[]'::jsonb))
      ORDER BY i.name)
      FROM public.inventory_count_lines l JOIN public.items i ON i.id=l.item_id WHERE l.count_id=c.id),'[]'::jsonb))
    ORDER BY c.created_at DESC) FROM (
      SELECT id,warehouse_id,scope,status,count_date,notes,created_at,approved_at
      FROM public.inventory_counts ORDER BY created_at DESC LIMIT 200
    ) c),'[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.read_stocktake_counts(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.read_stocktake_counts(text)
  TO anon,authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
 THEN
      RAISE EXCEPTION 'أحد أسطر الدفعة يحتوي على رقم دبلك أو تسلسل غير صحيح.';
    END IF;

    v_dablak_key := inventory_internal.dablak_numeric(v_number);
    v_from_key := inventory_internal.dablak_numeric(v_from);
    v_to_key := inventory_internal.dablak_numeric(v_to);

    IF v_dablak_key = ANY(v_seen_dablak) THEN
      RAISE EXCEPTION 'رقم الدبلك % مكرر داخل الدفعة.',v_number;
    END IF;
    v_seen_dablak := array_append(v_seen_dablak,v_dablak_key);

    IF v_to_key < v_from_key THEN
      RAISE EXCEPTION 'نهاية التسلسل للدبلك % يجب أن تساوي بدايته أو تكون أكبر منها.',v_number;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.inventory_count_dablak_lines d
      WHERE d.count_id=p_count_id AND d.item_id=p_item_id AND d.dablak_key=v_dablak_key
    ) THEN
      RAISE EXCEPTION 'الدبلك % مسجل مسبقاً في هذا الجرد.',v_number;
    END IF;

    IF EXISTS (
      SELECT 1 FROM inventory_internal.dablak_rows r
      WHERE r.item_id=p_item_id AND r.bundle_key=v_dablak_key
    ) AND NOT EXISTS (
      SELECT 1 FROM inventory_internal.dablak_positions p
      WHERE p.item_id=p_item_id AND p.bundle_key=v_dablak_key
        AND p.kind='warehouse' AND p.location=v_count.warehouse_id AND p.balance=1
    ) THEN
      RAISE EXCEPTION 'الدبلك % مسجل في الحركات السابقة لكنه غير موجود كرصيد متاح في هذا المستودع.',v_number;
    END IF;

    INSERT INTO public.inventory_count_dablak_lines(
      count_id,item_id,dablak_number,dablak_key,serial_from,serial_to,
      serial_from_key,serial_to_key,created_by
    ) VALUES (
      p_count_id,p_item_id,v_number,v_dablak_key,v_from,v_to,v_from_key,v_to_key,p_actor
    ) RETURNING id INTO v_id;

    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'id',v_id,'dablak_number',v_number,'serial_from',v_from,'serial_to',v_to
    ));
    v_added := v_added + 1;
  END LOOP;

  IF v_count.status='draft' THEN
    UPDATE public.inventory_counts SET status='counting' WHERE id=p_count_id;
  END IF;

  INSERT INTO public.audit_log(user_name,action,module,record_id,new_data,description)
  SELECT full_name,'add','inventory_counts',p_count_id::text,
    jsonb_build_object('item_id',p_item_id,'bulk_count',v_added,'dablak_lines',v_result),
    'تسجيل مجموعة أرقام دبلك موجودة فعلياً أثناء الجرد'
  FROM public.app_users WHERE id=p_actor;

  RETURN v_result;
END;
$;
REVOKE ALL ON FUNCTION inventory_internal.insert_inventory_count_dablak_batch(uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.save_inventory_count_dablak_batch(
  p_count_id uuid,p_item_id uuid,p_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $
DECLARE v_actor uuid:=public.require_app_user_id();
BEGIN
  IF NOT (public.user_can(v_actor,'balances','edit') OR public.user_can(v_actor,'balances','add')) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تسجيل أرقام الدبالك في الجرد' USING ERRCODE='42501';
  END IF;
  RETURN inventory_internal.insert_inventory_count_dablak_batch(v_actor,p_count_id,p_item_id,p_rows);
END;
$;

CREATE FUNCTION public.app_save_inventory_count_dablak_batch(
  p_token text,p_count_id uuid,p_item_id uuid,p_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $
DECLARE v_actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT (dalalek_stocktake.allowed(v_actor,'edit') OR dalalek_stocktake.allowed(v_actor,'add')) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تسجيل أرقام الدبالك في الجرد' USING ERRCODE='42501';
  END IF;
  RETURN inventory_internal.insert_inventory_count_dablak_batch(v_actor,p_count_id,p_item_id,p_rows);
END;
$;

CREATE OR REPLACE FUNCTION public.read_stocktake_counts(p_token text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT dalalek_stocktake.allowed(actor,'view') THEN RAISE EXCEPTION 'لا تملك صلاحية عرض الجرد' USING ERRCODE='42501'; END IF;
  RETURN COALESCE((SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
    'warehouse',(SELECT jsonb_build_object('name',w.name) FROM public.warehouses w WHERE w.id=c.warehouse_id),
    'adjustment',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'voucher_number',v.voucher_number))
      FROM public.vouchers v WHERE v.inventory_count_id=c.id),'[]'::jsonb),
    'lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'count_id',l.count_id,'item_id',l.item_id,
      'expected_quantity',l.expected_quantity,'counted_quantity',l.counted_quantity,'base_unit',l.base_unit,'notes',l.notes,
      'item',jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'unit',i.unit),
      'dablak_lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',d.id,'dablak_number',d.dablak_number,
        'serial_from',d.serial_from,'serial_to',d.serial_to) ORDER BY d.dablak_key)
        FROM public.inventory_count_dablak_lines d WHERE d.count_id=l.count_id AND d.item_id=l.item_id),'[]'::jsonb))
      ORDER BY i.name)
      FROM public.inventory_count_lines l JOIN public.items i ON i.id=l.item_id WHERE l.count_id=c.id),'[]'::jsonb))
    ORDER BY c.created_at DESC) FROM (
      SELECT id,warehouse_id,scope,status,count_date,notes,created_at,approved_at
      FROM public.inventory_counts ORDER BY created_at DESC LIMIT 200
    ) c),'[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.read_stocktake_counts(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_inventory_count_dablak(uuid,uuid,text,text,text),
  public.delete_inventory_count_dablak(uuid),
  public.app_save_inventory_count_dablak(text,uuid,uuid,text,text,text),
  public.app_delete_inventory_count_dablak(text,uuid),
  public.read_stocktake_counts(text)
  TO anon,authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
