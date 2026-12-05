BEGIN;

-- Roll out with the verified-session client. This closes the legacy actor-ID API.
CREATE OR REPLACE FUNCTION public.user_can(p_user_id uuid, p_module text, p_action text, p_voucher_type text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE allowed boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('view','add','edit','delete','print','approve','cancel','export','edit_approved') THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT FROM public.app_users WHERE id=p_user_id AND is_active) THEN RETURN false; END IF;
  IF EXISTS (SELECT FROM public.app_users WHERE id=p_user_id AND role='admin') THEN RETURN true; END IF;
  IF p_module='users' THEN RETURN false; END IF;
  IF p_voucher_type IS NOT NULL AND p_action IN ('view','add','edit','delete','print') THEN
    EXECUTE format('SELECT can_view AND %I FROM public.transaction_type_permissions WHERE user_id=$1 AND transaction_type=$2', 'can_'||p_action)
      INTO allowed USING p_user_id,p_voucher_type;
  ELSE
    EXECUTE format('SELECT can_view AND %I FROM public.user_permissions WHERE user_id=$1 AND module=$2', 'can_'||p_action)
      INTO allowed USING p_user_id,p_module;
  END IF;
  RETURN COALESCE(allowed,false);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.user_can(uuid,text,text,text) FROM PUBLIC,anon,authenticated;

-- Old endpoints accepted the identity of an actor as an argument. Internal
-- functions still use these routines after deriving the actor from the session.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'
      AND (p.proargnames[1] IN ('p_actor_id','p_user_id') OR p.proname IN ('login_user','login_auth_email','enroll_auth_account','get_user_profile'))
      AND NOT (p.proname IN ('ensure_user_permissions','ensure_transaction_type_permissions') AND p.pronargs=1)
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
  END LOOP;
END;
$$;

-- Preserve table structure and stock RPCs. Apply an explicit grant whitelist
-- and remove old permissive policies on the tables covered by this rollout.
DO $$
DECLARE t text; p record;
BEGIN
  FOREACH t IN ARRAY ARRAY['items','warehouses','departments','vouchers','transactions','stock_thresholds','voucher_type_colors','user_permissions','transaction_type_permissions','audit_log','app_users']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC,anon,authenticated',t);
    FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename=t LOOP
      EXECUTE format('DROP POLICY %I ON public.%I',p.policyname,t);
    END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['items','warehouses','departments'] LOOP
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO authenticated',t);
    EXECUTE format('CREATE POLICY section_add ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT public.inventory_permission(%L,''add'')))',t,t);
    EXECUTE format('CREATE POLICY section_edit ON public.%I FOR UPDATE TO authenticated USING ((SELECT public.inventory_permission(%L,''edit''))) WITH CHECK ((SELECT public.inventory_permission(%L,''edit'')))',t,t,t);
    EXECUTE format('CREATE POLICY section_delete ON public.%I FOR DELETE TO authenticated USING ((SELECT public.inventory_permission(%L,''delete'')))',t,t);
  END LOOP;
END;
$$;

-- Reference lists are used in authorised vouchers and in stock/count screens.
-- They do not grant access to write records or to navigate to their pages.
CREATE FUNCTION public.can_view_voucher_reference()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM unnest(ARRAY['receipt','issue','return','transfer_wh','transfer_dept']) AS t(kind)
    WHERE public.inventory_permission('transactions','view',t.kind)
  );
$$;
REVOKE EXECUTE ON FUNCTION public.can_view_voucher_reference() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_view_voucher_reference() TO authenticated;

CREATE POLICY section_view ON public.items FOR SELECT TO authenticated USING (
  (SELECT public.inventory_permission('items','view')) OR (SELECT public.inventory_permission('balances','view'))
  OR (SELECT public.inventory_permission('departments','view')) OR (SELECT public.can_view_voucher_reference()));
CREATE POLICY section_view ON public.warehouses FOR SELECT TO authenticated USING (
  (SELECT public.inventory_permission('warehouses','view')) OR (SELECT public.inventory_permission('balances','view'))
  OR (SELECT public.inventory_permission('departments','view')) OR (SELECT public.can_view_voucher_reference()));
CREATE POLICY section_view ON public.departments FOR SELECT TO authenticated USING (
  (SELECT public.inventory_permission('departments','view')) OR (SELECT public.can_view_voucher_reference()));

GRANT SELECT ON public.vouchers,public.transactions,public.stock_thresholds,public.voucher_type_colors,
  public.user_permissions,public.transaction_type_permissions TO authenticated;
CREATE POLICY allowed_voucher ON public.vouchers FOR SELECT TO authenticated USING (
  CASE WHEN inventory_count_id IS NULL THEN public.inventory_permission('transactions','view',voucher_type)
       ELSE (SELECT public.inventory_permission('balances','view')) END);
CREATE POLICY allowed_transaction ON public.transactions FOR SELECT TO authenticated USING (
  EXISTS (SELECT FROM public.vouchers v WHERE v.id=transactions.voucher_id));
CREATE POLICY balances_view ON public.stock_thresholds FOR SELECT TO authenticated USING (
  (SELECT public.inventory_permission('balances','view')));
CREATE POLICY voucher_colors_view ON public.voucher_type_colors FOR SELECT TO authenticated USING (
  (SELECT public.can_view_voucher_reference()));
CREATE POLICY own_permissions_or_admin ON public.user_permissions FOR SELECT TO authenticated USING (
  user_id=(SELECT public.current_app_user_id()) OR (SELECT public.inventory_permission('users','view')));
CREATE POLICY own_permissions_or_admin ON public.transaction_type_permissions FOR SELECT TO authenticated USING (
  user_id=(SELECT public.current_app_user_id()) OR (SELECT public.inventory_permission('users','view')));

-- Keep complete balances independent of the user's ability to see voucher
-- lines. Move the existing definitions intact; PostgreSQL preserves dependencies.
CREATE SCHEMA IF NOT EXISTS inventory_internal;
REVOKE ALL ON SCHEMA inventory_internal FROM PUBLIC,anon,authenticated;
ALTER VIEW public.warehouse_stock_balances SET SCHEMA inventory_internal;
ALTER VIEW public.department_stock_balances SET SCHEMA inventory_internal;
REVOKE ALL ON inventory_internal.warehouse_stock_balances,inventory_internal.department_stock_balances
  FROM PUBLIC,anon,authenticated;
CREATE VIEW public.warehouse_stock_balances WITH (security_barrier=true) AS
  SELECT b.* FROM inventory_internal.warehouse_stock_balances b
  WHERE current_user NOT IN ('anon','authenticated') OR (SELECT public.inventory_permission('balances','view'));
CREATE VIEW public.department_stock_balances WITH (security_barrier=true) AS
  SELECT b.* FROM inventory_internal.department_stock_balances b
  WHERE current_user NOT IN ('anon','authenticated') OR (
    (SELECT public.inventory_permission('balances','view')) AND (SELECT public.inventory_permission('departments','view'))
  );
REVOKE ALL ON public.warehouse_stock_balances,public.department_stock_balances FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.warehouse_stock_balances,public.department_stock_balances TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_voucher(p_voucher_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid := public.require_app_user_id(); kind text;
BEGIN
  SELECT voucher_type INTO kind FROM public.vouchers WHERE id=p_voucher_id AND inventory_count_id IS NULL FOR UPDATE;
  IF kind IS NULL OR NOT public.inventory_permission('transactions','view',kind)
      OR NOT public.inventory_permission('transactions','approve') THEN
    RAISE EXCEPTION 'لا تملك صلاحية اعتماد هذا السند' USING ERRCODE='42501';
  END IF;
  PERFORM public.approve_voucher(actor,p_voucher_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.approve_voucher(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.approve_voucher(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_audit_log(p_limit integer)
RETURNS SETOF public.audit_log LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF NOT public.inventory_permission('audit_log','view') THEN
    RAISE EXCEPTION 'لا تملك صلاحية عرض سجل التدقيق' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT a.* FROM public.audit_log a
    LEFT JOIN public.vouchers v ON v.id::text=a.record_id AND a.module='transactions'
    WHERE public.inventory_permission('users','view')
      OR CASE WHEN a.module='transactions' THEN v.id IS NOT NULL
        AND public.inventory_permission('transactions','view',v.voucher_type)
        AND v.inventory_count_id IS NULL
      ELSE public.inventory_permission(a.module,'view') END
    ORDER BY a.created_at DESC,a.id
    LIMIT least(greatest(p_limit,1),500);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.list_audit_log(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_audit_log(integer) TO authenticated;

-- The legacy client wrote audit rows directly. A verified session supplies
-- the actor name, while the voucher-edit RPC retains ownership of edit records.
CREATE FUNCTION public.record_section_audit(p_action text,p_module text,p_description text,p_record_id text,p_before jsonb,p_after jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid := public.require_app_user_id(); actor_name text; allowed boolean;
BEGIN
  allowed := CASE p_module
    WHEN 'users' THEN public.inventory_permission('users','view') AND p_action IN ('create','update','delete','reset_password','activate','deactivate')
    WHEN 'items' THEN CASE p_action
      WHEN 'create' THEN public.inventory_permission('items','add')
      WHEN 'update' THEN public.inventory_permission('items','edit')
      WHEN 'delete' THEN public.inventory_permission('items','delete')
      ELSE false END
    WHEN 'transactions' THEN CASE p_action
      WHEN 'approve' THEN public.inventory_permission('transactions','approve') AND EXISTS (
        SELECT FROM public.vouchers v WHERE v.id::text=p_record_id AND v.approved_by=actor
          AND v.status='approved' AND public.inventory_permission('transactions','view',v.voucher_type)
      )
      WHEN 'cancel' THEN public.inventory_permission('transactions','cancel')
      ELSE false END
    ELSE false END;
  IF allowed IS DISTINCT FROM true THEN RAISE EXCEPTION 'عملية التدقيق غير مسموحة' USING ERRCODE='42501'; END IF;
  SELECT full_name INTO actor_name FROM public.app_users WHERE id=actor;
  INSERT INTO public.audit_log(user_name,action,module,record_id,old_data,new_data,description)
    VALUES (actor_name,p_action,p_module,p_record_id,p_before,p_after,p_description);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_section_audit(text,text,text,text,jsonb,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.record_section_audit(text,text,text,text,jsonb,jsonb) TO authenticated;

-- Keep object paths and files intact while switching this bucket to signed reads.
UPDATE storage.buckets SET public=false WHERE id='item-images';
CREATE POLICY no_anon_item_attachments ON storage.objects AS RESTRICTIVE FOR ALL TO anon
USING (bucket_id <> 'item-images') WITH CHECK (bucket_id <> 'item-images');
CREATE POLICY item_attachment_read ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
USING (bucket_id <> 'item-images' OR (SELECT public.inventory_permission('items','view')));
CREATE POLICY item_attachment_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (bucket_id <> 'item-images' OR (SELECT public.inventory_permission('items','add')) OR (SELECT public.inventory_permission('items','edit')));
CREATE POLICY item_attachment_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
USING (bucket_id <> 'item-images' OR (SELECT public.inventory_permission('items','edit')))
WITH CHECK (bucket_id <> 'item-images' OR (SELECT public.inventory_permission('items','edit')));
CREATE POLICY item_attachment_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
USING (bucket_id <> 'item-images' OR (SELECT public.inventory_permission('items','delete')) OR (SELECT public.inventory_permission('items','edit')));

COMMIT;
