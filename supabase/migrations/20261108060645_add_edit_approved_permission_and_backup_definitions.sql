ALTER TABLE public.user_permissions ADD COLUMN IF NOT EXISTS can_edit_approved boolean NOT NULL DEFAULT false;

UPDATE public.user_permissions SET can_edit_approved = can_approve WHERE can_edit_approved = false AND can_approve = true;

CREATE OR REPLACE FUNCTION public.user_can(p_user_id uuid, p_module text, p_action text, p_voucher_type text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
v_role text;
v_active boolean;
v_result boolean;
BEGIN
IF p_action NOT IN ('view','add','edit','delete','print','approve','cancel','export','edit_approved') THEN
RAISE EXCEPTION 'Unknown permission action';
END IF;
SELECT role, is_active INTO v_role, v_active FROM app_users WHERE id = p_user_id;
IF NOT FOUND OR NOT v_active THEN
RETURN false;
END IF;
IF v_role = 'admin' THEN
RETURN true;
END IF;
IF p_voucher_type IS NOT NULL AND p_action IN ('view','add','edit','delete','print') THEN
EXECUTE format('SELECT COALESCE(%I, false) FROM transaction_type_permissions WHERE user_id = $1 AND transaction_type = $2', 'can_' || p_action)
INTO v_result USING p_user_id, p_voucher_type;
ELSE
EXECUTE format('SELECT COALESCE(%I, false) FROM user_permissions WHERE user_id = $1 AND module = $2', 'can_' || p_action)
INTO v_result USING p_user_id, p_module;
END IF;
RETURN COALESCE(v_result, false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_user_permission(p_actor_id uuid, p_id uuid, p_updates jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
IF NOT public.user_can(p_actor_id, 'users', 'edit') THEN
RAISE EXCEPTION 'لا تملك صلاحية تعديل الصلاحيات';
END IF;
UPDATE public.user_permissions up
SET can_view = COALESCE((p_updates->>'can_view')::boolean, up.can_view),
can_add = COALESCE((p_updates->>'can_add')::boolean, up.can_add),
can_edit = COALESCE((p_updates->>'can_edit')::boolean, up.can_edit),
can_delete = COALESCE((p_updates->>'can_delete')::boolean, up.can_delete),
can_print = COALESCE((p_updates->>'can_print')::boolean, up.can_print),
can_approve = COALESCE((p_updates->>'can_approve')::boolean, up.can_approve),
can_cancel = COALESCE((p_updates->>'can_cancel')::boolean, up.can_cancel),
can_export = COALESCE((p_updates->>'can_export')::boolean, up.can_export),
can_edit_approved = COALESCE((p_updates->>'can_edit_approved')::boolean, up.can_edit_approved)
WHERE up.id = p_id;
IF NOT FOUND THEN
RAISE EXCEPTION 'الصلاحية غير موجودة';
END IF;
END;
$function$;

DO $$
DECLARE
  d text;
BEGIN
  d := pg_get_functiondef('public.edit_voucher(uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb,text)'::regprocedure);
  IF position('''transactions'', ''approve'', v_voucher.voucher_type' IN d) = 0 THEN
    RAISE EXCEPTION 'edit_voucher approve check not found';
  END IF;
  d := replace(d, '''transactions'', ''approve'', v_voucher.voucher_type', '''transactions'', ''edit_approved'', v_voucher.voucher_type');
  EXECUTE d;
END $$;

CREATE TABLE IF NOT EXISTS backup_20261108.function_definitions AS
SELECT p.oid::regprocedure::text AS signature, pg_get_functiondef(p.oid) AS definition
FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace;

CREATE TABLE IF NOT EXISTS backup_20261108.policy_definitions AS
SELECT schemaname, tablename, policyname, permissive, roles::text, cmd, qual, with_check
FROM pg_policies WHERE schemaname = 'public';
