BEGIN;
-- Existing username/password verification stays in the database and uses the same hashes.
CREATE OR REPLACE FUNCTION public.verify_inventory_login(p_username text,p_password text)
RETURNS TABLE(id uuid,username text,full_name text,role text,is_active boolean,
  created_at timestamptz,updated_at timestamptz,linked_auth_id uuid,auth_version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.id,u.username,u.full_name,u.role,u.is_active,u.created_at,u.updated_at,
    a.auth_user_id,a.auth_email_version
  FROM public.login_user(p_username,p_password) u JOIN public.app_users a USING(id);
$$;

CREATE OR REPLACE FUNCTION public.link_inventory_login(p_user_id uuid,p_auth_id uuid,p_auth_version integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.app_users SET auth_user_id=p_auth_id
  WHERE id=p_user_id AND is_active AND auth_user_id IS NULL AND auth_email_version=p_auth_version;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.inventory_session_profile()
RETURNS TABLE(id uuid,username text,full_name text,role text,is_active boolean,
  created_at timestamptz,updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT a.id,a.username,a.full_name,a.role,a.is_active,a.created_at,a.updated_at
  FROM public.app_users a WHERE a.id=public.current_app_user_id();
$$;

-- Cap repeated attempts per username before checking the existing bcrypt hash.
CREATE TABLE IF NOT EXISTS public.inventory_login_attempts (
  username_key text PRIMARY KEY,
  attempted_at timestamptz NOT NULL,
  attempts integer NOT NULL
);
ALTER TABLE public.inventory_login_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_login_attempts FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.take_inventory_login_attempt(p_username text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_attempts integer; v_now timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.inventory_login_attempts(username_key,attempted_at,attempts)
  VALUES (md5(lower(btrim(p_username))),v_now,1)
  ON CONFLICT(username_key) DO UPDATE SET
    attempted_at=CASE WHEN public.inventory_login_attempts.attempted_at < v_now-interval '5 minutes'
      THEN v_now ELSE public.inventory_login_attempts.attempted_at END,
    attempts=CASE WHEN public.inventory_login_attempts.attempted_at < v_now-interval '5 minutes'
      THEN 1 ELSE least(public.inventory_login_attempts.attempts+1,9) END
  RETURNING attempts INTO v_attempts;
  RETURN v_attempts<=8;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.take_inventory_login_attempt(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.take_inventory_login_attempt(text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.verify_inventory_login(text,text),public.link_inventory_login(uuid,uuid,integer)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.verify_inventory_login(text,text),public.link_inventory_login(uuid,uuid,integer)
  TO service_role;
REVOKE EXECUTE ON FUNCTION public.inventory_session_profile() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.inventory_session_profile() TO authenticated;
COMMIT;
