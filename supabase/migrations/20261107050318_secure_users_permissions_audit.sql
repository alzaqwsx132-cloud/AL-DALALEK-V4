CREATE OR REPLACE FUNCTION public.login_user(p_username text, p_password text)
RETURNS TABLE (id uuid, username text, full_name text, role text, is_active boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$
  SELECT u.id, u.username, u.full_name, u.role, u.is_active, u.created_at, u.updated_at
  FROM public.app_users u
  WHERE u.username = p_username AND u.is_active
    AND u.password_hash = crypt(p_password, u.password_hash);
$$;

CREATE OR REPLACE FUNCTION public.get_user_profile(p_user_id uuid)
RETURNS TABLE (id uuid, username text, full_name text, role text, is_active boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT u.id, u.username, u.full_name, u.role, u.is_active, u.created_at, u.updated_at
  FROM public.app_users u
  WHERE u.id = p_user_id AND u.is_active;
$$;

CREATE OR REPLACE FUNCTION public.list_users(p_actor_id uuid)
RETURNS TABLE (id uuid, username text, full_name text, role text, is_active boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.user_can(p_actor_id, 'users', 'view') THEN
    RAISE EXCEPTION 'لا تملك صلاحية عرض المستخدمين';
  END IF;
  RETURN QUERY
    SELECT u.id, u.username, u.full_name, u.role, u.is_active, u.created_at, u.updated_at
    FROM public.app_users u
    ORDER BY u.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_user(p_actor_id uuid, p_username text, p_full_name text, p_password text, p_role text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_id uuid;
  v_module text;
BEGIN
  IF NOT public.user_can(p_actor_id, 'users', 'add') THEN
    RAISE EXCEPTION 'لا تملك صلاحية إضافة المستخدمين';
  END IF;
  IF length(trim(coalesce(p_username, ''))) = 0 OR length(trim(coalesce(p_full_name, ''))) = 0 OR length(coalesce(p_password, '')) = 0 THEN
    RAISE EXCEPTION 'الرجاء إدخال جميع البيانات';
  END IF;
  IF p_role NOT IN ('admin', 'user') THEN
    RAISE EXCEPTION 'دور المستخدم غير صالح';
  END IF;

  INSERT INTO public.app_users (username, full_name, password_hash, role, is_active)
  VALUES (trim(p_username), trim(p_full_name), crypt(p_password, gen_salt('bf')), p_role, true)
  RETURNING app_users.id INTO v_id;

  FOREACH v_module IN ARRAY ARRAY['items','warehouses','departments','transactions','transfers','balances','reports','users','settings','audit_log']
  LOOP
    INSERT INTO public.user_permissions (user_id, module) VALUES (v_id, v_module);
  END LOOP;

  IF p_role = 'admin' THEN
    UPDATE public.user_permissions up
    SET can_view = true, can_add = true, can_edit = true, can_delete = true,
        can_print = true, can_approve = true, can_cancel = true, can_export = true
    WHERE up.user_id = v_id;
  END IF;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_user(p_actor_id uuid, p_id uuid, p_full_name text, p_role text, p_is_active boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.user_can(p_actor_id, 'users', 'edit') THEN
    RAISE EXCEPTION 'لا تملك صلاحية تعديل المستخدمين';
  END IF;
  IF p_role IS NOT NULL AND p_role NOT IN ('admin', 'user') THEN
    RAISE EXCEPTION 'دور المستخدم غير صالح';
  END IF;
  IF p_id = p_actor_id AND p_is_active IS FALSE THEN
    RAISE EXCEPTION 'لا يمكن تعطيل حسابك الحالي';
  END IF;

  UPDATE public.app_users u
  SET full_name = COALESCE(NULLIF(trim(p_full_name), ''), u.full_name),
      role = COALESCE(p_role, u.role),
      is_active = COALESCE(p_is_active, u.is_active),
      updated_at = now()
  WHERE u.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'المستخدم غير موجود';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.reset_user_password(p_actor_id uuid, p_id uuid, p_password text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.user_can(p_actor_id, 'users', 'edit') THEN
    RAISE EXCEPTION 'لا تملك صلاحية تعديل المستخدمين';
  END IF;
  IF length(coalesce(p_password, '')) = 0 THEN
    RAISE EXCEPTION 'الرجاء إدخال كلمة المرور الجديدة';
  END IF;

  UPDATE public.app_users u
  SET password_hash = crypt(p_password, gen_salt('bf')), updated_at = now()
  WHERE u.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'المستخدم غير موجود';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_user(p_actor_id uuid, p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.user_can(p_actor_id, 'users', 'delete') THEN
    RAISE EXCEPTION 'لا تملك صلاحية حذف المستخدمين';
  END IF;
  IF p_id = p_actor_id THEN
    RAISE EXCEPTION 'لا يمكن حذف حسابك الحالي';
  END IF;
  DELETE FROM public.app_users u WHERE u.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'المستخدم غير موجود';
  END IF;
END;
$$;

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
  FROM unnest(ARRAY['items','warehouses','departments','transactions','transfers','balances','reports','users','settings','audit_log']) AS m(module)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.user_permissions up WHERE up.user_id = p_user_id AND up.module = m.module
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ensure_transaction_type_permissions(p_actor_id uuid, p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF p_actor_id IS DISTINCT FROM p_user_id AND NOT public.user_can(p_actor_id, 'users', 'edit') THEN
    RAISE EXCEPTION 'لا تملك صلاحية تعديل الصلاحيات';
  END IF;
  INSERT INTO public.transaction_type_permissions (user_id, transaction_type)
  SELECT p_user_id, t.transaction_type
  FROM unnest(ARRAY['receipt','issue','return','transfer_wh','transfer_dept']) AS t(transaction_type)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.transaction_type_permissions tp WHERE tp.user_id = p_user_id AND tp.transaction_type = t.transaction_type
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_user_permission(p_actor_id uuid, p_id uuid, p_updates jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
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
      can_export = COALESCE((p_updates->>'can_export')::boolean, up.can_export)
  WHERE up.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الصلاحية غير موجودة';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_transaction_type_permission(p_actor_id uuid, p_id uuid, p_updates jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.user_can(p_actor_id, 'users', 'edit') THEN
    RAISE EXCEPTION 'لا تملك صلاحية تعديل الصلاحيات';
  END IF;
  UPDATE public.transaction_type_permissions tp
  SET can_view = COALESCE((p_updates->>'can_view')::boolean, tp.can_view),
      can_add = COALESCE((p_updates->>'can_add')::boolean, tp.can_add),
      can_edit = COALESCE((p_updates->>'can_edit')::boolean, tp.can_edit),
      can_delete = COALESCE((p_updates->>'can_delete')::boolean, tp.can_delete),
      can_print = COALESCE((p_updates->>'can_print')::boolean, tp.can_print)
  WHERE tp.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الصلاحية غير موجودة';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_audit_log(p_actor_id uuid, p_limit integer DEFAULT 200)
RETURNS SETOF public.audit_log
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.user_can(p_actor_id, 'audit_log', 'view') THEN
    RAISE EXCEPTION 'لا تملك صلاحية عرض سجل التدقيق';
  END IF;
  RETURN QUERY
    SELECT a.* FROM public.audit_log a
    ORDER BY a.created_at DESC
    LIMIT least(greatest(p_limit, 1), 500);
END;
$$;

DROP FUNCTION IF EXISTS public.verify_password(text, text);

REVOKE EXECUTE ON FUNCTION public.user_can(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.hash_password(text) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.login_user(text, text), public.get_user_profile(uuid), public.list_users(uuid),
  public.create_user(uuid, text, text, text, text), public.update_user(uuid, uuid, text, text, boolean),
  public.reset_user_password(uuid, uuid, text), public.delete_user(uuid, uuid), public.ensure_user_permissions(uuid, uuid),
  public.ensure_transaction_type_permissions(uuid, uuid), public.set_user_permission(uuid, uuid, jsonb),
  public.set_transaction_type_permission(uuid, uuid, jsonb), public.list_audit_log(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.login_user(text, text), public.get_user_profile(uuid), public.list_users(uuid),
  public.create_user(uuid, text, text, text, text), public.update_user(uuid, uuid, text, text, boolean),
  public.reset_user_password(uuid, uuid, text), public.delete_user(uuid, uuid), public.ensure_user_permissions(uuid, uuid),
  public.ensure_transaction_type_permissions(uuid, uuid), public.set_user_permission(uuid, uuid, jsonb),
  public.set_transaction_type_permission(uuid, uuid, jsonb), public.list_audit_log(uuid, integer) TO anon, authenticated;

REVOKE ALL ON public.app_users FROM anon, authenticated;
DROP POLICY IF EXISTS anon_select_app_users ON public.app_users;
DROP POLICY IF EXISTS anon_insert_app_users ON public.app_users;
DROP POLICY IF EXISTS anon_update_app_users ON public.app_users;
DROP POLICY IF EXISTS anon_delete_app_users ON public.app_users;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.user_permissions FROM anon, authenticated;
DROP POLICY IF EXISTS anon_insert_user_permissions ON public.user_permissions;
DROP POLICY IF EXISTS anon_update_user_permissions ON public.user_permissions;
DROP POLICY IF EXISTS anon_delete_user_permissions ON public.user_permissions;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.transaction_type_permissions FROM anon, authenticated;
DROP POLICY IF EXISTS anon_insert_transaction_type_permissions ON public.transaction_type_permissions;
DROP POLICY IF EXISTS anon_update_transaction_type_permissions ON public.transaction_type_permissions;
DROP POLICY IF EXISTS anon_delete_transaction_type_permissions ON public.transaction_type_permissions;

REVOKE SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.audit_log FROM anon, authenticated;
DROP POLICY IF EXISTS anon_select_audit_log ON public.audit_log;
DROP POLICY IF EXISTS anon_delete_audit_log ON public.audit_log;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proconfig IS NULL
  LOOP
    EXECUTE 'ALTER FUNCTION ' || r.sig || ' SET search_path = public, extensions';
  END LOOP;
END $$;
