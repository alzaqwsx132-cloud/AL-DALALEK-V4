BEGIN;

CREATE TABLE IF NOT EXISTS public.user_record_visibility (
  user_id uuid PRIMARY KEY REFERENCES public.app_users(id) ON DELETE CASCADE,
  item_ids uuid[],
  department_ids uuid[]
);
ALTER TABLE public.user_record_visibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_record_visibility FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION dalalek_stocktake.record_actor()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT u.id
  FROM dalalek_stocktake.sessions s
  JOIN public.app_users u ON u.id=s.user_id
  JOIN dalalek_stocktake.accounts a ON a.user_id=u.id AND a.role=u.role AND a.auth_version=u.auth_email_version
  WHERE u.is_active AND s.auth_version=u.auth_email_version AND s.expires_at>statement_timestamp()
    AND s.token_hash=extensions.digest(substring(
      NULLIF(current_setting('request.headers',true),'')::jsonb->>'x-client-info'
      FROM '^dalalek-scope/1 ([0-9a-f]{64})$'), 'sha256');
$$;
REVOKE ALL ON FUNCTION dalalek_stocktake.record_actor() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.app_record_access_profile(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',u.id,'username',u.username,'full_name',u.full_name,'role',u.role,
    'is_active',u.is_active,'created_at',u.created_at,'updated_at',u.updated_at)
  FROM public.app_users u WHERE u.id=dalalek_stocktake.require_actor(p_token);
$$;

CREATE OR REPLACE FUNCTION dalalek_stocktake.visibility(p_actor uuid,p_id uuid,p_kind text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT COALESCE((
    SELECT u.role='admin' OR CASE p_kind
      WHEN 'items' THEN s.item_ids IS NULL OR p_id=ANY(s.item_ids)
      WHEN 'departments' THEN s.department_ids IS NULL OR p_id=ANY(s.department_ids)
      ELSE false END
    FROM public.app_users u LEFT JOIN public.user_record_visibility s ON s.user_id=u.id
    WHERE u.id=p_actor AND u.is_active
  ),false);
$$;

CREATE OR REPLACE FUNCTION dalalek_stocktake.voucher_visible(
  p_actor uuid,p_voucher uuid,p_from uuid,p_to uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT (p_from IS NULL OR dalalek_stocktake.visibility(p_actor,p_from,'departments'))
    AND (p_to IS NULL OR dalalek_stocktake.visibility(p_actor,p_to,'departments'))
    AND NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.voucher_id=p_voucher AND (
         NOT dalalek_stocktake.visibility(p_actor,t.item_id,'items')
      OR (t.department_id IS NOT NULL AND NOT dalalek_stocktake.visibility(p_actor,t.department_id,'departments'))
      OR (t.to_department_id IS NOT NULL AND NOT dalalek_stocktake.visibility(p_actor,t.to_department_id,'departments'))
    ));
$$;

CREATE OR REPLACE FUNCTION public.app_get_user_visibility(p_token text,p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE data public.user_record_visibility;
BEGIN
  IF NOT dalalek_stocktake.is_admin(dalalek_stocktake.require_actor(p_token)) THEN
    RAISE EXCEPTION 'هذه العملية لمدير النظام فقط' USING ERRCODE='42501';
  END IF;
  SELECT * INTO data FROM public.user_record_visibility WHERE user_id=p_user_id;
  RETURN jsonb_build_object('items',jsonb_build_object('limited',data.item_ids IS NOT NULL,
    'ids',COALESCE(data.item_ids,ARRAY[]::uuid[])), 'departments',
    jsonb_build_object('limited',data.department_ids IS NOT NULL,'ids',COALESCE(data.department_ids,ARRAY[]::uuid[])));
END;
$$;

CREATE OR REPLACE FUNCTION public.app_set_user_visibility(
  p_token text,p_user_id uuid,p_limit_items boolean,p_items uuid[],p_limit_departments boolean,p_departments uuid[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT dalalek_stocktake.is_admin(actor) THEN RAISE EXCEPTION 'هذه العملية لمدير النظام فقط' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.app_users WHERE id=p_user_id AND role<>'admin' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'اختر حساب موظف' USING ERRCODE='42501'; END IF;
  IF p_limit_items IS NULL OR p_limit_departments IS NULL THEN RAISE EXCEPTION 'إعدادات الإظهار غير صالحة'; END IF;
  IF (p_limit_items AND EXISTS (SELECT FROM unnest(p_items) AS chosen(id) WHERE NOT EXISTS
    (SELECT FROM public.items WHERE id=chosen.id))) OR
    (p_limit_departments AND EXISTS (SELECT FROM unnest(p_departments) AS chosen(id) WHERE NOT EXISTS
    (SELECT FROM public.departments WHERE id=chosen.id))) THEN
    RAISE EXCEPTION 'أحد السجلات المحددة غير موجود';
  END IF;
  INSERT INTO public.user_record_visibility(user_id,item_ids,department_ids)
  VALUES (p_user_id,
    CASE WHEN p_limit_items THEN ARRAY(SELECT DISTINCT id FROM unnest(p_items) AS picked(id) ORDER BY id) END,
    CASE WHEN p_limit_departments THEN ARRAY(SELECT DISTINCT id FROM unnest(p_departments) AS picked(id) ORDER BY id) END)
  ON CONFLICT(user_id) DO UPDATE SET item_ids=EXCLUDED.item_ids,department_ids=EXCLUDED.department_ids;
  INSERT INTO public.audit_log(user_name,action,module,record_id,description)
  SELECT full_name,'update','users',p_user_id::text,'تحديث الأصناف والأقسام الظاهرة'
  FROM public.app_users WHERE id=actor;
END;
$$;

CREATE OR REPLACE FUNCTION dalalek_stocktake.strict_record_access()
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$ SELECT false $$;
REVOKE ALL ON FUNCTION dalalek_stocktake.strict_record_access(),dalalek_stocktake.visibility(uuid,uuid,text),
  dalalek_stocktake.voucher_visible(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.app_record_visible(p_kind text,p_id uuid,p_from uuid DEFAULT NULL,p_to uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=COALESCE(dalalek_stocktake.record_actor(),public.current_app_user_id());
BEGIN
  IF actor IS NULL THEN RETURN NOT dalalek_stocktake.strict_record_access(); END IF;
  IF p_kind='vouchers' THEN RETURN dalalek_stocktake.voucher_visible(actor,p_id,p_from,p_to); END IF;
  IF p_kind='transactions' THEN
    RETURN EXISTS (SELECT FROM public.vouchers v WHERE v.id=p_id AND dalalek_stocktake.voucher_visible(actor,v.id,v.department_id,v.to_department_id));
  END IF;
  RETURN dalalek_stocktake.visibility(actor,p_id,p_kind);
END;
$$;
REVOKE ALL ON FUNCTION public.app_record_visible(text,uuid,uuid,uuid), public.app_record_access_profile(text),
  public.app_get_user_visibility(text,uuid),public.app_set_user_visibility(text,uuid,boolean,uuid[],boolean,uuid[])
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.app_record_visible(text,uuid,uuid,uuid), public.app_record_access_profile(text),
  public.app_get_user_visibility(text,uuid),public.app_set_user_visibility(text,uuid,boolean,uuid[],boolean,uuid[])
TO anon,authenticated;

-- Restrictive policies preserve the existing functional grants and filter joined queries and exports as well.
CREATE POLICY app_record_item_limit ON public.items AS RESTRICTIVE FOR SELECT TO anon,authenticated
  USING (public.app_record_visible('items',id));
CREATE POLICY app_record_department_limit ON public.departments AS RESTRICTIVE FOR SELECT TO anon,authenticated
  USING (public.app_record_visible('departments',id));
CREATE POLICY app_record_voucher_limit ON public.vouchers AS RESTRICTIVE FOR SELECT TO anon,authenticated
  USING (public.app_record_visible('vouchers',id,department_id,to_department_id));
CREATE POLICY app_record_transaction_limit ON public.transactions AS RESTRICTIVE FOR SELECT TO anon,authenticated
  USING (public.app_record_visible('transactions',voucher_id));
CREATE POLICY app_record_threshold_limit ON public.stock_thresholds AS RESTRICTIVE FOR SELECT TO anon,authenticated
  USING (public.app_record_visible('items',item_id));

CREATE VIEW public.app_warehouse_stock_balances WITH (security_barrier=true) AS
  SELECT b.* FROM public.warehouse_stock_balances b
  WHERE public.app_record_visible('items',b.item_id);
CREATE VIEW public.app_department_stock_balances WITH (security_barrier=true) AS
  SELECT b.* FROM public.department_stock_balances b
  WHERE public.app_record_visible('items',b.item_id) AND public.app_record_visible('departments',b.department_id);
REVOKE ALL ON public.app_warehouse_stock_balances,public.app_department_stock_balances FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.app_warehouse_stock_balances,public.app_department_stock_balances TO anon,authenticated;

CREATE OR REPLACE FUNCTION dalalek_stocktake.audit_snapshot_visible(p_actor uuid,p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE line jsonb; key text; reference text;
BEGIN
  IF p_payload IS NULL THEN RETURN true; END IF;
  FOREACH key IN ARRAY ARRAY['item_id','department_id','to_department_id'] LOOP
    reference:=p_payload->>key;
    IF reference IS NOT NULL AND NOT dalalek_stocktake.visibility(p_actor,reference::uuid,
       CASE WHEN key='item_id' THEN 'items' ELSE 'departments' END) THEN RETURN false; END IF;
  END LOOP;
  IF jsonb_typeof(p_payload->'lines')='array' THEN
    FOR line IN SELECT value FROM jsonb_array_elements(p_payload->'lines') LOOP
      IF NOT dalalek_stocktake.audit_snapshot_visible(p_actor,line) THEN RETURN false; END IF;
    END LOOP;
  END IF;
  RETURN true;
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION dalalek_stocktake.audit_snapshot_visible(uuid,jsonb) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.app_scoped_audit_log(p_token text,p_limit integer)
RETURNS SETOF public.audit_log LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT public.user_can(actor,'audit_log','view') THEN RAISE EXCEPTION 'لا تملك صلاحية عرض سجل التدقيق' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT a.* FROM public.audit_log a
  WHERE dalalek_stocktake.is_admin(actor) OR (
    dalalek_stocktake.audit_snapshot_visible(actor,a.old_data) AND dalalek_stocktake.audit_snapshot_visible(actor,a.new_data)
    AND CASE
      WHEN a.module IN ('items','departments') THEN public.user_can(actor,a.module,'view')
        AND dalalek_stocktake.visibility(actor,CASE WHEN a.record_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN a.record_id::uuid END,a.module)
        AND a.record_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      WHEN a.module='transactions' THEN EXISTS (SELECT FROM public.vouchers v WHERE v.id::text=a.record_id
        AND public.user_can(actor,'transactions','view',v.voucher_type)
        AND dalalek_stocktake.voucher_visible(actor,v.id,v.department_id,v.to_department_id))
      WHEN a.module IN ('inventory_counts','balances') THEN NOT EXISTS (
        SELECT FROM public.user_record_visibility s WHERE s.user_id=actor AND (s.item_ids IS NOT NULL OR s.department_ids IS NOT NULL))
        AND public.user_can(actor,a.module,'view')
      ELSE false END)
  ORDER BY a.created_at DESC LIMIT least(greatest(p_limit,1),500);
END;
$$;
REVOKE ALL ON FUNCTION public.app_scoped_audit_log(text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.app_scoped_audit_log(text,integer) TO anon,authenticated;

CREATE OR REPLACE FUNCTION dalalek_stocktake.count_visible(p_actor uuid,p_count uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT NOT EXISTS (SELECT FROM public.inventory_count_lines l WHERE l.count_id=p_count
    AND NOT dalalek_stocktake.visibility(p_actor,l.item_id,'items'));
$$;
REVOKE ALL ON FUNCTION dalalek_stocktake.count_visible(uuid,uuid) FROM PUBLIC,anon,authenticated;

-- Reuse the existing stocktake definitions, retaining balance locks, accounting and audit behavior.
DO $scopes$
DECLARE s record; source text;
BEGIN
  FOR s IN SELECT * FROM (VALUES
    ('public.read_stocktake_counts(text)',
      'FROM public.inventory_counts ORDER BY created_at', 'FROM public.inventory_counts WHERE dalalek_stocktake.count_visible(actor,id) ORDER BY created_at'),
    ('public.app_start_inventory_count(text,uuid,text,uuid[],text)',
      'IF NOT EXISTS (SELECT 1 FROM public.warehouses',
      'IF (p_scope=''full'' AND EXISTS (SELECT FROM public.items WHERE NOT dalalek_stocktake.visibility(v_actor,id,''items''))) OR (p_scope=''partial'' AND EXISTS (SELECT FROM unnest(p_item_ids) AS chosen(id) WHERE NOT dalalek_stocktake.visibility(v_actor,chosen.id,''items''))) THEN RAISE EXCEPTION ''اختَر أصناف الجرد من القائمة المسموح بها'' USING ERRCODE=''42501''; END IF; IF NOT EXISTS (SELECT 1 FROM public.warehouses'),
    ('public.app_save_inventory_count_line(text,uuid,uuid,numeric,text)','SELECT * INTO v_count',
      'IF NOT dalalek_stocktake.count_visible(v_actor,p_count_id) THEN RAISE EXCEPTION ''الجرد يتضمن أصنافاً غير مسموحة'' USING ERRCODE=''42501''; END IF; SELECT * INTO v_count'),
    ('public.app_submit_inventory_count(text,uuid)','SELECT * INTO v_count',
      'IF NOT dalalek_stocktake.count_visible(v_actor,p_count_id) THEN RAISE EXCEPTION ''الجرد يتضمن أصنافاً غير مسموحة'' USING ERRCODE=''42501''; END IF; SELECT * INTO v_count'),
    ('public.app_cancel_inventory_count(text,uuid,text)','SELECT * INTO v_count',
      'IF NOT dalalek_stocktake.count_visible(v_actor,p_count_id) THEN RAISE EXCEPTION ''الجرد يتضمن أصنافاً غير مسموحة'' USING ERRCODE=''42501''; END IF; SELECT * INTO v_count')
  ) AS setup(signature,needle,replacement)
  LOOP
    source:=pg_get_functiondef(s.signature::regprocedure);
    IF strpos(source,s.needle)=0 THEN RAISE EXCEPTION 'Unexpected function definition: %',s.signature; END IF;
    EXECUTE replace(source,s.needle,s.replacement);
  END LOOP;
END;
$scopes$;

NOTIFY pgrst,'reload schema';
COMMIT;
