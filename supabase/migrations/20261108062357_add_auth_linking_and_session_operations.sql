/*
# Link Supabase Auth sessions to existing app accounts, add session-derived operations

This migration is additive. Existing functions and permissions are unchanged, so the current app keeps working while the new sign-in path is verified.

1. New columns on app_users
- auth_user_id: the Supabase Auth account linked to this app user (unique).
- auth_email_version: incremented whenever the password changes, so an old auth account is never reused.

2. New functions
- auth_email_for: deterministic sign-in address for an app user (internal identifier, not a real mailbox).
- login_auth_email: returns that address for an active app user, used before sign-in.
- enroll_auth_account: links the signed-in auth account to the app user after re-verifying the existing password and email.
- current_app_user_id and require_app_user_id: resolve the app user from the verified session.
- Session operations: versions of each voucher, inventory, and user operation that take no user ID from the browser. Each one calls the existing function with the session's user.

3. Triggers
- Changing a password clears the auth link, so a reset forces re-enrollment and an old session stops mapping to an app user.

4. Security
- Session operations are granted only to the authenticated role.
- Legacy functions are not changed here and stay callable until the client switch is verified.

5. Notes
- No data is changed. Passwords and permissions stay as they are.
- Revoking legacy access is a separate migration, applied only after both accounts sign in.
*/

ALTER TABLE public.app_users
  ADD COLUMN IF NOT EXISTS auth_user_id uuid UNIQUE,
  ADD COLUMN IF NOT EXISTS auth_email_version integer NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.auth_email_for(p_id uuid, p_version integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'u' || replace(p_id::text, '-', '') || '.v' || p_version::text || '@dalalek.app';
$$;

CREATE OR REPLACE FUNCTION public.login_auth_email(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.auth_email_for(u.id, u.auth_email_version)
  FROM public.app_users u
  WHERE u.id = p_user_id AND u.is_active;
$$;

CREATE OR REPLACE FUNCTION public.reset_auth_link_on_password_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash THEN
    NEW.auth_user_id := NULL;
    NEW.auth_email_version := OLD.auth_email_version + 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS app_users_reset_auth_link ON public.app_users;
CREATE TRIGGER app_users_reset_auth_link
  BEFORE UPDATE OF password_hash ON public.app_users
  FOR EACH ROW EXECUTE FUNCTION public.reset_auth_link_on_password_change();

CREATE OR REPLACE FUNCTION public.enroll_auth_account(p_username text, p_password text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text := auth.jwt() ->> 'email';
  v_user public.app_users%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR v_email IS NULL THEN
    RAISE EXCEPTION 'تسجيل الدخول مطلوب' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_user
  FROM public.app_users u
  WHERE u.username = p_username
    AND u.is_active
    AND u.password_hash = crypt(p_password, u.password_hash);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'بيانات الاعتماد غير صحيحة' USING ERRCODE = '42501';
  END IF;

  IF v_email IS DISTINCT FROM public.auth_email_for(v_user.id, v_user.auth_email_version) THEN
    RAISE EXCEPTION 'بيانات الاعتماد غير صحيحة' USING ERRCODE = '42501';
  END IF;

  IF v_user.auth_user_id = v_uid THEN
    RETURN;
  END IF;

  IF v_user.auth_user_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.app_users x WHERE x.auth_user_id = v_uid) THEN
    RAISE EXCEPTION 'الحساب مرتبط بالفعل' USING ERRCODE = '42501';
  END IF;

  UPDATE public.app_users SET auth_user_id = v_uid WHERE id = v_user.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id
  FROM public.app_users u
  WHERE u.auth_user_id = auth.uid() AND u.is_active;
$$;

CREATE OR REPLACE FUNCTION public.require_app_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_id uuid := public.current_app_user_id();
BEGIN
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'تسجيل الدخول مطلوب' USING ERRCODE = '42501';
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_voucher(p_voucher_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.approve_voucher(public.require_app_user_id(), p_voucher_id); $$;

CREATE OR REPLACE FUNCTION public.cancel_voucher(p_voucher_id uuid, p_reason text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.cancel_voucher(public.require_app_user_id(), p_voucher_id, p_reason); $$;

CREATE OR REPLACE FUNCTION public.create_voucher(
  p_request_id uuid, p_voucher_type text, p_voucher_date date,
  p_warehouse_id uuid, p_to_warehouse_id uuid, p_department_id uuid, p_to_department_id uuid,
  p_notes text, p_lines jsonb, p_approve boolean)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.create_voucher(public.require_app_user_id(), p_request_id, p_voucher_type, p_voucher_date,
  p_warehouse_id, p_to_warehouse_id, p_department_id, p_to_department_id, p_notes, p_lines, p_approve); $$;

CREATE OR REPLACE FUNCTION public.edit_voucher(
  p_voucher_id uuid, p_warehouse_id uuid, p_to_warehouse_id uuid,
  p_department_id uuid, p_to_department_id uuid, p_notes text, p_lines jsonb, p_reason text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.edit_voucher(public.require_app_user_id(), p_voucher_id, p_warehouse_id, p_to_warehouse_id,
  p_department_id, p_to_department_id, p_notes, p_lines, p_reason); $$;

CREATE OR REPLACE FUNCTION public.set_stock_threshold(p_item_id uuid, p_warehouse_id uuid, p_min_quantity numeric)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.set_stock_threshold(public.require_app_user_id(), p_item_id, p_warehouse_id, p_min_quantity); $$;

CREATE OR REPLACE FUNCTION public.set_voucher_type_color(p_voucher_type text, p_color text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.set_voucher_type_color(public.require_app_user_id(), p_voucher_type, p_color); $$;

CREATE OR REPLACE FUNCTION public.reset_voucher_type_colors()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.reset_voucher_type_colors(public.require_app_user_id()); $$;

CREATE OR REPLACE FUNCTION public.create_user(p_username text, p_full_name text, p_password text, p_role text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.create_user(public.require_app_user_id(), p_username, p_full_name, p_password, p_role); $$;

CREATE OR REPLACE FUNCTION public.update_user(p_id uuid, p_full_name text, p_role text, p_is_active boolean)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.update_user(public.require_app_user_id(), p_id, p_full_name, p_role, p_is_active); $$;

CREATE OR REPLACE FUNCTION public.delete_user(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.delete_user(public.require_app_user_id(), p_id); $$;

CREATE OR REPLACE FUNCTION public.reset_user_password(p_id uuid, p_password text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.reset_user_password(public.require_app_user_id(), p_id, p_password); $$;

CREATE OR REPLACE FUNCTION public.list_users()
RETURNS TABLE(id uuid, username text, full_name text, role text, is_active boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT * FROM public.list_users(public.require_app_user_id()); $$;

CREATE OR REPLACE FUNCTION public.list_audit_log(p_limit integer)
RETURNS SETOF public.audit_log
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT * FROM public.list_audit_log(public.require_app_user_id(), p_limit); $$;

CREATE OR REPLACE FUNCTION public.ensure_user_permissions(p_user_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.ensure_user_permissions(public.require_app_user_id(), p_user_id); $$;

CREATE OR REPLACE FUNCTION public.ensure_transaction_type_permissions(p_user_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.ensure_transaction_type_permissions(public.require_app_user_id(), p_user_id); $$;

CREATE OR REPLACE FUNCTION public.set_user_permission(p_id uuid, p_updates jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.set_user_permission(public.require_app_user_id(), p_id, p_updates); $$;

CREATE OR REPLACE FUNCTION public.set_transaction_type_permission(p_id uuid, p_updates jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public.set_transaction_type_permission(public.require_app_user_id(), p_id, p_updates); $$;

REVOKE EXECUTE ON FUNCTION public.auth_email_for(uuid, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.reset_auth_link_on_password_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.login_auth_email(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.login_auth_email(uuid) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enroll_auth_account(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enroll_auth_account(text, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.current_app_user_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_app_user_id() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.require_app_user_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.require_app_user_id() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.approve_voucher(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_voucher(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.cancel_voucher(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_voucher(uuid, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.create_voucher(uuid, text, date, uuid, uuid, uuid, uuid, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_voucher(uuid, text, date, uuid, uuid, uuid, uuid, text, jsonb, boolean) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.edit_voucher(uuid, uuid, uuid, uuid, uuid, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_voucher(uuid, uuid, uuid, uuid, uuid, text, jsonb, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.set_stock_threshold(uuid, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_stock_threshold(uuid, uuid, numeric) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.set_voucher_type_color(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_voucher_type_color(text, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.reset_voucher_type_colors() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_voucher_type_colors() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.create_user(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_user(text, text, text, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.update_user(uuid, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user(uuid, text, text, boolean) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_user(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.reset_user_password(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_user_password(uuid, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.list_users() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_users() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.list_audit_log(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_audit_log(integer) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_user_permissions(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_user_permissions(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_transaction_type_permissions(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_transaction_type_permissions(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.set_user_permission(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_permission(uuid, jsonb) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.set_transaction_type_permission(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_transaction_type_permission(uuid, jsonb) TO authenticated;
