BEGIN;
ALTER TABLE public.user_permissions DROP CONSTRAINT IF EXISTS user_permissions_module_check;
ALTER TABLE public.user_permissions ADD CONSTRAINT user_permissions_module_check
  CHECK (module IN ('dashboard','items','warehouses','departments','transactions','transfers','balances','reports','users','settings','audit_log'));
INSERT INTO public.user_permissions(user_id,module)
SELECT id,'dashboard' FROM public.app_users WHERE role<>'admin'
ON CONFLICT(user_id,module) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ensure_user_permissions(p_actor_id uuid, p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.user_can(p_actor_id, 'users', 'edit') THEN
    RAISE EXCEPTION 'لا تملك صلاحية تعديل الصلاحيات';
  END IF;
  INSERT INTO public.user_permissions (user_id, module)
  SELECT p_user_id, m.module
  FROM unnest(ARRAY['dashboard','items','warehouses','departments','transactions','transfers','balances','reports','users','settings','audit_log']) AS m(module)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.user_permissions up WHERE up.user_id = p_user_id AND up.module = m.module
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.add_default_dashboard_permission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  INSERT INTO public.user_permissions(user_id,module) VALUES(NEW.id,'dashboard')
  ON CONFLICT(user_id,module) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.add_default_dashboard_permission() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER add_default_dashboard_permission AFTER INSERT ON public.app_users
FOR EACH ROW WHEN (NEW.role IS DISTINCT FROM 'admin') EXECUTE FUNCTION public.add_default_dashboard_permission();
CREATE OR REPLACE FUNCTION public.set_user_permission(p_actor_id uuid, p_id uuid, p_updates jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
IF EXISTS (SELECT 1 FROM public.user_permissions WHERE id=p_id AND module='dashboard') AND
   (public.current_app_user_id() IS DISTINCT FROM p_actor_id OR
    NOT EXISTS (SELECT 1 FROM public.app_users WHERE id=p_actor_id AND is_active AND role='admin'))
THEN RAISE EXCEPTION 'عرض لوحة التحكم يحدده المدير فقط' USING ERRCODE='42501';
END IF;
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
COMMIT;
