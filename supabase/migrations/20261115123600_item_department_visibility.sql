BEGIN;

CREATE TABLE public.user_record_visibility (
  user_id uuid PRIMARY KEY REFERENCES public.app_users(id) ON DELETE CASCADE,
  item_ids uuid[],
  department_ids uuid[]
);
ALTER TABLE public.user_record_visibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_record_visibility FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.inventory_item_visible(p_item_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT COALESCE((
    SELECT a.role='admin' OR s.item_ids IS NULL OR p_item_id=ANY(s.item_ids)
    FROM public.app_users a LEFT JOIN public.user_record_visibility s ON s.user_id=a.id
    WHERE a.id=public.current_app_user_id() AND a.is_active
  ),false);
$$;

CREATE FUNCTION public.inventory_department_visible(p_department_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT COALESCE((
    SELECT a.role='admin' OR s.department_ids IS NULL OR p_department_id=ANY(s.department_ids)
    FROM public.app_users a LEFT JOIN public.user_record_visibility s ON s.user_id=a.id
    WHERE a.id=public.current_app_user_id() AND a.is_active
  ),false);
$$;

CREATE FUNCTION public.inventory_voucher_visible(p_voucher_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.vouchers v WHERE v.id=p_voucher_id
      AND CASE WHEN v.inventory_count_id IS NULL THEN public.inventory_permission('transactions','view',v.voucher_type)
        ELSE public.inventory_permission('inventory_counts','view') OR public.inventory_permission('item_movements','view') END
      AND (v.department_id IS NULL OR public.inventory_department_visible(v.department_id))
      AND (v.to_department_id IS NULL OR public.inventory_department_visible(v.to_department_id))
      AND NOT EXISTS (
        SELECT 1 FROM public.transactions t WHERE t.voucher_id=v.id AND (
          NOT public.inventory_item_visible(t.item_id)
          OR (t.department_id IS NOT NULL AND NOT public.inventory_department_visible(t.department_id))
          OR (t.to_department_id IS NOT NULL AND NOT public.inventory_department_visible(t.to_department_id))
        )
      )
  );
$$;

CREATE FUNCTION public.get_user_visibility(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE row_data public.user_record_visibility;
BEGIN
  PERFORM public.require_inventory_admin();
  SELECT * INTO row_data FROM public.user_record_visibility WHERE user_id=p_user_id;
  RETURN jsonb_build_object(
    'items',jsonb_build_object('limited',row_data.item_ids IS NOT NULL,'ids',COALESCE(row_data.item_ids,ARRAY[]::uuid[])),
    'departments',jsonb_build_object('limited',row_data.department_ids IS NOT NULL,'ids',COALESCE(row_data.department_ids,ARRAY[]::uuid[]))
  );
END;
$$;

CREATE FUNCTION public.set_user_visibility(
  p_user_id uuid, p_limit_items boolean, p_items uuid[], p_limit_departments boolean, p_departments uuid[]
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid := public.require_inventory_admin();
BEGIN
  PERFORM 1 FROM public.app_users WHERE id=p_user_id AND role<>'admin' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'اختر حساب موظف' USING ERRCODE='42501'; END IF;
  IF p_limit_items IS NULL OR p_limit_departments IS NULL THEN RAISE EXCEPTION 'إعدادات الإظهار غير صالحة'; END IF;
  IF p_limit_items AND EXISTS (
      SELECT 1 FROM unnest(p_items) AS requested(id) WHERE NOT EXISTS (SELECT 1 FROM public.items i WHERE i.id=requested.id))
    OR p_limit_departments AND EXISTS (
      SELECT 1 FROM unnest(p_departments) AS requested(id) WHERE NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id=requested.id))
  THEN RAISE EXCEPTION 'أحد السجلات المحددة غير موجود'; END IF;

  INSERT INTO public.user_record_visibility(user_id,item_ids,department_ids)
  VALUES (p_user_id,
    CASE WHEN p_limit_items THEN ARRAY(SELECT DISTINCT id FROM unnest(p_items) AS picked(id) ORDER BY id) END,
    CASE WHEN p_limit_departments THEN ARRAY(SELECT DISTINCT id FROM unnest(p_departments) AS picked(id) ORDER BY id) END)
  ON CONFLICT (user_id) DO UPDATE SET item_ids=EXCLUDED.item_ids,department_ids=EXCLUDED.department_ids;

  INSERT INTO public.audit_log(user_name,action,module,record_id,description)
  SELECT full_name,'update','users',p_user_id::text,'تحديث الأصناف والأقسام الظاهرة'
  FROM public.app_users WHERE id=actor;
END;
$$;

REVOKE ALL ON FUNCTION public.inventory_item_visible(uuid),public.inventory_department_visible(uuid),public.inventory_voucher_visible(uuid),
  public.get_user_visibility(uuid),public.set_user_visibility(uuid,boolean,uuid[],boolean,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_item_visible(uuid),public.inventory_department_visible(uuid),public.inventory_voucher_visible(uuid),
  public.get_user_visibility(uuid),public.set_user_visibility(uuid,boolean,uuid[],boolean,uuid[]) TO authenticated;

CREATE POLICY item_visibility ON public.items AS RESTRICTIVE FOR SELECT TO authenticated USING (public.inventory_item_visible(id));
CREATE POLICY department_visibility ON public.departments AS RESTRICTIVE FOR SELECT TO authenticated USING (public.inventory_department_visible(id));
ALTER POLICY allowed_voucher ON public.vouchers USING (public.inventory_voucher_visible(id));
ALTER POLICY inventory_count_lines_read ON public.inventory_count_lines USING (
  (SELECT public.inventory_permission('inventory_counts','view'))
  AND public.inventory_item_visible(item_id)
  AND EXISTS (SELECT 1 FROM public.inventory_counts c WHERE c.id=count_id)
);

CREATE OR REPLACE VIEW public.warehouse_stock_balances WITH (security_barrier=true) AS
  SELECT b.* FROM inventory_internal.warehouse_stock_balances b
  WHERE current_user NOT IN ('anon','authenticated')
    OR ((SELECT public.inventory_permission('balances','view')) AND public.inventory_item_visible(b.item_id));
CREATE OR REPLACE VIEW public.department_stock_balances WITH (security_barrier=true) AS
  SELECT b.* FROM inventory_internal.department_stock_balances b
  WHERE current_user NOT IN ('anon','authenticated')
    OR ((SELECT public.inventory_permission('balances','view')) AND (SELECT public.inventory_permission('departments','view'))
      AND public.inventory_item_visible(b.item_id) AND public.inventory_department_visible(b.department_id));

CREATE POLICY stock_threshold_visibility ON public.stock_thresholds AS RESTRICTIVE
FOR SELECT TO authenticated USING (public.inventory_item_visible(item_id));

CREATE POLICY scoped_item_attachment_read ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  bucket_id <> 'item-images' OR EXISTS (
    SELECT 1 FROM public.items i
    WHERE split_part(split_part(i.image_url, '/item-images/', 2), '?', 1)=name
       OR split_part(split_part(i.file_url, '/item-images/', 2), '?', 1)=name
  )
  OR (SELECT public.inventory_permission('users','view'))
);

-- Bind new item and department references to the session's scope even when
-- voucher and stock operations use SECURITY DEFINER internally.
CREATE FUNCTION public.check_inventory_write_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF TG_TABLE_NAME='transactions' OR TG_TABLE_NAME='stock_thresholds' THEN
      IF NOT public.inventory_item_visible(NEW.item_id) THEN
        RAISE EXCEPTION 'الصنف غير مصرح به' USING ERRCODE='42501';
      END IF;
    END IF;
    IF TG_TABLE_NAME='transactions' OR TG_TABLE_NAME='vouchers' THEN
      IF (NEW.department_id IS NOT NULL AND NOT public.inventory_department_visible(NEW.department_id))
        OR (NEW.to_department_id IS NOT NULL AND NOT public.inventory_department_visible(NEW.to_department_id))
      THEN RAISE EXCEPTION 'القسم غير مصرح به' USING ERRCODE='42501'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.check_inventory_write_scope() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER check_voucher_write_scope BEFORE INSERT OR UPDATE OF department_id,to_department_id
ON public.vouchers FOR EACH ROW EXECUTE FUNCTION public.check_inventory_write_scope();
CREATE TRIGGER check_transaction_write_scope BEFORE INSERT OR UPDATE OF item_id,department_id,to_department_id
ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.check_inventory_write_scope();
CREATE TRIGGER check_stock_threshold_write_scope BEFORE INSERT OR UPDATE OF item_id
ON public.stock_thresholds FOR EACH ROW EXECUTE FUNCTION public.check_inventory_write_scope();

-- Older audit snapshots may carry lines no longer present on the voucher. Keep
-- those snapshots out of restricted reports unless the entire record is visible.
CREATE FUNCTION public.inventory_snapshot_visible(p_data jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT (SELECT public.inventory_permission('users','view')) OR (NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(p_data->'lines')='array' THEN p_data->'lines' ELSE '[]'::jsonb END
    ) AS snapshot(line) WHERE
      (line->>'item_id') IS NULL
      OR NOT public.inventory_item_visible((line->>'item_id')::uuid)
      OR (line->>'department_id' IS NOT NULL AND NOT public.inventory_department_visible((line->>'department_id')::uuid))
      OR (line->>'to_department_id' IS NOT NULL AND NOT public.inventory_department_visible((line->>'to_department_id')::uuid))
  )
  AND (p_data->>'department_id' IS NULL OR public.inventory_department_visible((p_data->>'department_id')::uuid))
  AND (p_data->>'to_department_id' IS NULL OR public.inventory_department_visible((p_data->>'to_department_id')::uuid)));
$$;
REVOKE ALL ON FUNCTION public.inventory_snapshot_visible(jsonb) FROM PUBLIC,anon,authenticated;

DO $$
DECLARE spec record; definition text; replacement text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.inventory_movement_users(uuid[])',
      'WHERE v.id=ANY(p_voucher_ids)', 'WHERE v.id=ANY(p_voucher_ids) AND public.inventory_voucher_visible(v.id)'),
    ('public.inventory_movement_edits(integer,integer)',
      'WHERE a.module=', 'WHERE public.inventory_voucher_visible(v.id) AND public.inventory_snapshot_visible(a.old_data) AND public.inventory_snapshot_visible(a.new_data) AND a.module='),
    ('public.list_audit_log(integer)',
      'OR CASE WHEN a.module=', 'OR CASE WHEN a.module=''items'' THEN CASE WHEN a.record_id IS NULL THEN false ELSE public.inventory_item_visible(CASE WHEN a.record_id ~* ''^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'' THEN a.record_id::uuid END) AND public.inventory_permission(''items'',''view'') END WHEN a.module=''departments'' THEN CASE WHEN a.record_id IS NULL THEN false ELSE public.inventory_department_visible(CASE WHEN a.record_id ~* ''^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'' THEN a.record_id::uuid END) AND public.inventory_permission(''departments'',''view'') END WHEN a.module=''users'' THEN false WHEN a.module='),
    ('public.list_audit_log(integer)',
      'v.id IS NOT NULL', 'v.id IS NOT NULL AND public.inventory_voucher_visible(v.id) AND public.inventory_snapshot_visible(a.old_data) AND public.inventory_snapshot_visible(a.new_data)'),
    ('public.start_inventory_count(uuid,text,uuid[],text)',
      'IF p_scope NOT IN', 'IF p_scope=''full'' AND EXISTS (SELECT 1 FROM public.items WHERE NOT public.inventory_item_visible(id)) THEN RAISE EXCEPTION ''الجرد الشامل يتطلب صلاحية عرض جميع الأصناف'' USING ERRCODE=''42501''; END IF; IF p_scope=''partial'' AND EXISTS (SELECT 1 FROM unnest(p_item_ids) AS chosen(id) WHERE NOT public.inventory_item_visible(chosen.id)) THEN RAISE EXCEPTION ''أحد الأصناف غير مصرح به'' USING ERRCODE=''42501''; END IF; IF p_scope NOT IN'),
    ('public.save_inventory_count_line(uuid,uuid,numeric,text)',
      'SELECT * INTO v_count', 'IF NOT public.inventory_item_visible(p_item_id) THEN RAISE EXCEPTION ''الصنف غير مصرح به'' USING ERRCODE=''42501''; END IF; SELECT * INTO v_count'),
    ('public.submit_inventory_count(uuid)',
      'SELECT * INTO v_count', 'IF EXISTS (SELECT 1 FROM public.inventory_count_lines WHERE count_id=p_count_id AND NOT public.inventory_item_visible(item_id)) THEN RAISE EXCEPTION ''سجل الجرد يحتوي أصنافاً غير مصرح بها'' USING ERRCODE=''42501''; END IF; SELECT * INTO v_count')
  ) specs(signature,original,revised)
  LOOP
    definition:=pg_get_functiondef(spec.signature::regprocedure);
    replacement:=replace(definition,spec.original,spec.revised);
    IF definition=replacement THEN RAISE EXCEPTION 'Unexpected definition for %',spec.signature; END IF;
    EXECUTE replacement;
  END LOOP;
END;
$$;

COMMIT;
