BEGIN;

CREATE SCHEMA dalalek_stocktake;
REVOKE ALL ON SCHEMA dalalek_stocktake FROM PUBLIC, anon, authenticated;

-- Pin stocktake identity to the accounts already in the private application.
-- A role or password changed by older UUID-based RPCs cannot authorize stocktake.
CREATE TABLE dalalek_stocktake.accounts (
  user_id uuid PRIMARY KEY REFERENCES public.app_users(id) ON DELETE CASCADE,
  role text NOT NULL,
  auth_version integer NOT NULL
);
ALTER TABLE dalalek_stocktake.accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dalalek_stocktake.accounts FROM PUBLIC, anon, authenticated;
INSERT INTO dalalek_stocktake.accounts(user_id,role,auth_version)
SELECT id,role,auth_email_version FROM public.app_users;

CREATE TABLE dalalek_stocktake.sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  auth_version integer NOT NULL
);
CREATE INDEX ON dalalek_stocktake.sessions(user_id, expires_at);
ALTER TABLE dalalek_stocktake.sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dalalek_stocktake.sessions FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.login_stocktake_account(p_username text,p_password text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE account record; secret text;
BEGIN
  IF p_username IS NULL OR p_password IS NULL OR length(p_username)>128 OR octet_length(p_password)>1024 THEN
    RETURN jsonb_build_object('outcome','invalid');
  END IF;
  IF NOT public.take_inventory_login_attempt(p_username) THEN
    RETURN jsonb_build_object('outcome','limited');
  END IF;
  SELECT * INTO account FROM public.verify_inventory_login(p_username,p_password);
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','invalid'); END IF;
  IF NOT EXISTS (SELECT 1 FROM dalalek_stocktake.accounts a WHERE a.user_id=account.id
    AND a.auth_version=account.auth_version AND a.role=account.role) THEN
    RETURN jsonb_build_object('outcome','unlinked','user',to_jsonb(account)-'linked_auth_id'-'auth_version');
  END IF;
  DELETE FROM public.inventory_login_attempts WHERE username_key=md5(lower(btrim(p_username)));
  DELETE FROM dalalek_stocktake.sessions WHERE user_id=account.id AND expires_at<=clock_timestamp();
  secret:=encode(extensions.gen_random_bytes(32),'hex');
  INSERT INTO dalalek_stocktake.sessions(token_hash,user_id,expires_at,auth_version)
  VALUES (extensions.digest(secret,'sha256'),account.id,clock_timestamp()+interval '12 hours',account.auth_version);
  RETURN jsonb_build_object('outcome','ok','token',secret,'user',to_jsonb(account)-'linked_auth_id'-'auth_version');
END;
$$;

CREATE FUNCTION dalalek_stocktake.require_actor(p_token text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid;
BEGIN
  IF p_token IS NOT NULL AND p_token ~ '^[0-9a-f]{64}$' THEN
    SELECT u.id INTO actor FROM dalalek_stocktake.sessions s JOIN public.app_users u ON u.id=s.user_id
    JOIN dalalek_stocktake.accounts a ON a.user_id=u.id AND a.role=u.role AND a.auth_version=u.auth_email_version
    WHERE s.token_hash=extensions.digest(p_token,'sha256') AND s.expires_at>statement_timestamp()
      AND u.is_active AND u.auth_email_version=s.auth_version;
  END IF;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'انتهت جلسة التطبيق. سجّل الدخول باسم المستخدم وكلمة المرور المعتادين.' USING ERRCODE='28000';
  END IF;
  RETURN actor;
END;
$$;

CREATE FUNCTION public.end_stocktake_session(p_token text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  DELETE FROM dalalek_stocktake.sessions WHERE token_hash=extensions.digest(p_token,'sha256');
$$;

CREATE FUNCTION dalalek_stocktake.is_admin(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.app_users WHERE id=p_actor AND is_active AND role='admin');
$$;

CREATE FUNCTION public.edit_stocktake_app_account(p_token text,p_operation text,p_args jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=dalalek_stocktake.require_actor(p_token);
  target uuid:=(p_args->>'p_id')::uuid;
BEGIN
  IF NOT dalalek_stocktake.is_admin(actor) THEN
    RAISE EXCEPTION 'هذه العملية متاحة لمدير النظام فقط' USING ERRCODE='42501';
  END IF;
  CASE p_operation
    WHEN 'create' THEN
      target:=public.create_user(actor,p_args->>'p_username',p_args->>'p_full_name',p_args->>'p_password',p_args->>'p_role');
    WHEN 'update' THEN
      PERFORM public.update_user(actor,target,p_args->>'p_full_name',p_args->>'p_role',(p_args->>'p_is_active')::boolean);
    WHEN 'reset' THEN PERFORM public.reset_user_password(actor,target,p_args->>'p_password');
    WHEN 'delete' THEN PERFORM public.delete_user(actor,target);
    ELSE RAISE EXCEPTION 'العملية غير صالحة';
  END CASE;
  IF p_operation IN ('create','reset') THEN
    INSERT INTO dalalek_stocktake.accounts(user_id,role,auth_version)
    SELECT id,role,auth_email_version FROM public.app_users WHERE id=target
    ON CONFLICT (user_id) DO UPDATE SET role=EXCLUDED.role,auth_version=EXCLUDED.auth_version;
  ELSIF p_operation='update' THEN
    UPDATE dalalek_stocktake.accounts a SET role=u.role
    FROM public.app_users u WHERE a.user_id=u.id AND u.id=target AND u.auth_email_version=a.auth_version;
  END IF;
  RETURN target;
END;
$$;

CREATE TABLE dalalek_stocktake.permissions (
  user_id uuid PRIMARY KEY REFERENCES public.app_users(id) ON DELETE CASCADE,
  can_view boolean NOT NULL DEFAULT false,
  can_add boolean NOT NULL DEFAULT false,
  can_edit boolean NOT NULL DEFAULT false,
  can_cancel boolean NOT NULL DEFAULT false,
  can_print boolean NOT NULL DEFAULT false,
  can_export boolean NOT NULL DEFAULT false
);
ALTER TABLE dalalek_stocktake.permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dalalek_stocktake.permissions FROM PUBLIC, anon, authenticated;

CREATE FUNCTION dalalek_stocktake.allowed(p_actor uuid,p_action text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT dalalek_stocktake.is_admin(p_actor) OR COALESCE((
    SELECT can_view AND CASE p_action WHEN 'view' THEN true WHEN 'add' THEN can_add
      WHEN 'edit' THEN can_edit WHEN 'cancel' THEN can_cancel WHEN 'print' THEN can_print
      WHEN 'export' THEN can_export ELSE false END FROM dalalek_stocktake.permissions WHERE user_id=p_actor
  ),false);
$$;

CREATE FUNCTION public.stocktake_account_permissions(p_token text,p_user uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=dalalek_stocktake.require_actor(p_token);
  target uuid:=COALESCE(p_user,actor);
  grant_row dalalek_stocktake.permissions;
BEGIN
  IF target<>actor AND NOT dalalek_stocktake.is_admin(actor) THEN
    RAISE EXCEPTION 'هذه العملية متاحة لمدير النظام فقط' USING ERRCODE='42501';
  END IF;
  SELECT * INTO grant_row FROM dalalek_stocktake.permissions WHERE user_id=target;
  RETURN jsonb_build_object('id',target,'user_id',target,'module','inventory_counts',
    'can_view',COALESCE(grant_row.can_view,false),'can_add',COALESCE(grant_row.can_add,false),
    'can_edit',COALESCE(grant_row.can_edit,false),'can_cancel',COALESCE(grant_row.can_cancel,false),
    'can_print',COALESCE(grant_row.can_print,false),'can_export',COALESCE(grant_row.can_export,false));
END;
$$;

CREATE FUNCTION public.update_stocktake_account_permission(p_token text,p_user uuid,p_action text,p_enabled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT dalalek_stocktake.is_admin(dalalek_stocktake.require_actor(p_token)) THEN
    RAISE EXCEPTION 'هذه العملية متاحة لمدير النظام فقط' USING ERRCODE='42501';
  END IF;
  IF p_action NOT IN ('can_view','can_add','can_edit','can_cancel','can_print','can_export') OR p_action IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'إذن الجرد غير صالح';
  END IF;
  INSERT INTO dalalek_stocktake.permissions(user_id) VALUES (p_user) ON CONFLICT DO NOTHING;
  EXECUTE format('UPDATE dalalek_stocktake.permissions SET %I=$1 WHERE user_id=$2',p_action) USING p_enabled,p_user;
END;
$$;

CREATE FUNCTION public.read_stocktake_counts(p_token text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT dalalek_stocktake.allowed(actor,'view') THEN
    RAISE EXCEPTION 'لا تملك صلاحية عرض الجرد' USING ERRCODE='42501';
  END IF;
  RETURN COALESCE((SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
    'warehouse',(SELECT jsonb_build_object('name',w.name) FROM public.warehouses w WHERE w.id=c.warehouse_id),
    'adjustment',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'voucher_number',v.voucher_number))
      FROM public.vouchers v WHERE v.inventory_count_id=c.id),'[]'::jsonb),
    'lines',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',l.id,'count_id',l.count_id,'item_id',l.item_id,
      'expected_quantity',l.expected_quantity,'counted_quantity',l.counted_quantity,'base_unit',l.base_unit,'notes',l.notes,
      'item',jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'unit',i.unit)))
      FROM public.inventory_count_lines l JOIN public.items i ON i.id=l.item_id WHERE l.count_id=c.id),'[]'::jsonb))
    ORDER BY c.created_at DESC) FROM (
      SELECT id,warehouse_id,scope,status,count_date,notes,created_at,approved_at
      FROM public.inventory_counts ORDER BY created_at DESC LIMIT 200
    ) c),'[]'::jsonb);
END;
$$;

CREATE FUNCTION public.app_start_inventory_count(p_token text,p_warehouse_id uuid,p_scope text,p_item_ids uuid[],p_notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_actor uuid := dalalek_stocktake.require_actor(p_token);
  v_id uuid;
  v_items integer;
BEGIN
  IF NOT dalalek_stocktake.allowed(v_actor,'add') THEN
    RAISE EXCEPTION 'لا تملك صلاحية بدء الجرد' USING ERRCODE='42501';
  END IF;
  IF p_scope IS NULL OR p_scope NOT IN ('full','partial') THEN
    RAISE EXCEPTION 'نوع الجرد غير صحيح';
  END IF;
  IF p_scope = 'partial' AND (p_item_ids IS NULL OR cardinality(p_item_ids) = 0) THEN
    RAISE EXCEPTION 'يجب تحديد الأصناف للجرد الجزئي';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id=p_warehouse_id) THEN
    RAISE EXCEPTION 'المستودع غير موجود';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_warehouse_id::text));
  IF EXISTS (SELECT 1 FROM public.inventory_counts c WHERE c.warehouse_id=p_warehouse_id AND c.status IN ('draft','counting','submitted')) THEN
    RAISE EXCEPTION 'يوجد جرد مفتوح لهذا المستودع';
  END IF;
  -- Never round fractional legacy balances or silently turn negative balances into a valid count.
  IF EXISTS (
    SELECT 1 FROM public.warehouse_stock_balances s
    WHERE s.warehouse_id=p_warehouse_id
      AND (p_scope='full' OR s.item_id=ANY(p_item_ids))
      AND (s.balance NOT BETWEEN 0 AND 999999999999 OR s.balance <> trunc(s.balance))
  ) THEN
    RAISE EXCEPTION 'يوجد رصيد تاريخي سالب أو كسري؛ يجب مراجعته دون تعديل تلقائي قبل إنشاء الجرد';
  END IF;
  INSERT INTO public.inventory_counts(warehouse_id,scope,notes,created_by)
    VALUES(p_warehouse_id,p_scope,NULLIF(btrim(p_notes),''),v_actor) RETURNING id INTO v_id;
  INSERT INTO public.inventory_count_lines(count_id,item_id,expected_quantity,base_unit,stock_revision)
  SELECT v_id,i.id,COALESCE(s.balance,0),i.unit,COALESCE(r.revision,0)
    FROM public.items i
    LEFT JOIN public.warehouse_stock_balances s ON s.item_id=i.id AND s.warehouse_id=p_warehouse_id
    LEFT JOIN public.inventory_stock_revisions r ON r.warehouse_id=p_warehouse_id AND r.item_id=i.id
    WHERE p_scope='full' OR i.id = ANY(p_item_ids);
  GET DIAGNOSTICS v_items = ROW_COUNT;
  IF v_items=0 THEN RAISE EXCEPTION 'لا توجد أصناف مطابقة في الجرد'; END IF;
  IF p_scope='partial' AND v_items <> (SELECT count(DISTINCT x) FROM unnest(p_item_ids) AS x) THEN
    RAISE EXCEPTION 'بعض الأصناف المحددة غير موجودة';
  END IF;
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.app_save_inventory_count_line(p_token text,p_count_id uuid,p_item_id uuid,p_quantity numeric,p_notes text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid := dalalek_stocktake.require_actor(p_token); v_count public.inventory_counts%ROWTYPE;
BEGIN
  IF NOT (dalalek_stocktake.allowed(v_actor,'edit') OR dalalek_stocktake.allowed(v_actor,'add')) THEN
    RAISE EXCEPTION 'لا تملك صلاحية إدخال العد' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الجرد غير موجود'; END IF;
  IF v_count.status NOT IN ('draft','counting') THEN RAISE EXCEPTION 'الجرد مغلق لإدخال الكميات'; END IF;
  IF p_quantity IS NULL OR p_quantity NOT BETWEEN 0 AND 999999999999 OR p_quantity <> trunc(p_quantity) THEN
    RAISE EXCEPTION 'الكمية الفعلية يجب أن تكون عدداً صحيحاً (صفر أو أكبر)';
  END IF;
  UPDATE public.inventory_count_lines
    SET counted_quantity=p_quantity,notes=NULLIF(btrim(p_notes),''),counted_by=v_actor,counted_at=now()
    WHERE count_id=p_count_id AND item_id=p_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'الصنف غير موجود في هذا الجرد'; END IF;
  IF v_count.status='draft' THEN
    UPDATE public.inventory_counts SET status='counting' WHERE id=p_count_id;
  END IF;
END;
$$;

CREATE FUNCTION public.app_submit_inventory_count(p_token text,p_count_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid := dalalek_stocktake.require_actor(p_token); v_count public.inventory_counts%ROWTYPE;
BEGIN
  IF NOT (dalalek_stocktake.allowed(v_actor,'edit') OR dalalek_stocktake.allowed(v_actor,'add')) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تقديم الجرد' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND OR v_count.status NOT IN ('draft','counting') THEN RAISE EXCEPTION 'لا يمكن تقديم هذا الجرد'; END IF;
  IF EXISTS (SELECT 1 FROM public.inventory_count_lines WHERE count_id=p_count_id AND counted_quantity IS NULL) THEN
    RAISE EXCEPTION 'يجب إدخال جميع الكميات الفعلية قبل تقديم الجرد';
  END IF;
  UPDATE public.inventory_counts SET status='submitted',submitted_by=v_actor,submitted_at=now() WHERE id=p_count_id;
END;
$$;

CREATE FUNCTION public.app_approve_inventory_count(p_token text,p_count_id uuid,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_actor uuid := dalalek_stocktake.require_actor(p_token);
  v_count public.inventory_counts%ROWTYPE;
  v_diff_count integer;
  v_voucher uuid;
  v_number text;
BEGIN
  IF NOT dalalek_stocktake.is_admin(v_actor) THEN
    RAISE EXCEPTION 'هذه العملية متاحة لمدير النظام فقط' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الجرد غير موجود'; END IF;
  IF v_count.status IN ('approved','closed') THEN RETURN; END IF;
  IF v_count.status<>'submitted' THEN RAISE EXCEPTION 'الجرد غير جاهز للاعتماد'; END IF;

  LOCK TABLE public.transactions IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (
    SELECT 1 FROM public.inventory_count_lines l JOIN public.items i ON i.id=l.item_id
    LEFT JOIN public.warehouse_stock_balances s ON s.item_id=l.item_id AND s.warehouse_id=v_count.warehouse_id
    LEFT JOIN public.inventory_stock_revisions r ON r.warehouse_id=v_count.warehouse_id AND r.item_id=l.item_id
    WHERE l.count_id=p_count_id AND (COALESCE(r.revision,0) IS DISTINCT FROM l.stock_revision OR COALESCE(s.balance,0) IS DISTINCT FROM l.expected_quantity
      OR i.unit IS DISTINCT FROM l.base_unit OR l.counted_quantity IS NULL)
  ) THEN
    RAISE EXCEPTION 'تغيّر الرصيد أو الوحدة منذ بدء الجرد. راجع الحركات وابدأ جرداً جديداً.';
  END IF;

  SELECT count(*) INTO v_diff_count FROM public.inventory_count_lines
  WHERE count_id=p_count_id AND counted_quantity IS DISTINCT FROM expected_quantity;
  IF v_diff_count>0 THEN
    IF length(btrim(COALESCE(p_reason,'')))<3 THEN RAISE EXCEPTION 'سبب اعتماد الفروقات مطلوب'; END IF;
    v_voucher:=gen_random_uuid();
    v_number:='INV-'||upper(replace(v_voucher::text,'-',''));
    -- Use the existing approved warehouse ledger. A decrease has no department
    -- because this is a physical inventory adjustment identified by inventory_count_id.
    INSERT INTO public.vouchers(id,voucher_number,voucher_type,voucher_date,status,
      warehouse_id,notes,created_by,approved_by,approved_at,inventory_count_id)
    VALUES(v_voucher,v_number,'receipt',CURRENT_DATE,'approved',
      v_count.warehouse_id,btrim(p_reason),v_actor,v_actor,clock_timestamp(),p_count_id);
    INSERT INTO public.transactions(transaction_number,transaction_type,item_id,warehouse_id,
      quantity,date,notes,status,voucher_id,line_no)
    SELECT v_number,CASE WHEN l.counted_quantity>l.expected_quantity THEN 'receipt' ELSE 'issue' END,
      l.item_id,v_count.warehouse_id,abs(l.counted_quantity-l.expected_quantity),CURRENT_DATE,
      l.notes,'approved',v_voucher,row_number() OVER (ORDER BY l.item_id)
    FROM public.inventory_count_lines l
    WHERE l.count_id=p_count_id AND l.counted_quantity<>l.expected_quantity;
    PERFORM public.assert_voucher_stock_not_negative(v_voucher);
  END IF;

  UPDATE public.inventory_counts SET status='approved', approved_by=v_actor, approved_at=clock_timestamp()
  WHERE id=p_count_id;
  INSERT INTO public.audit_log(user_name,action,module,record_id,old_data,new_data,description)
  SELECT full_name,'approve','inventory_counts',p_count_id::text,
    jsonb_build_object('status','submitted'),
    jsonb_build_object('status','approved','difference_lines',v_diff_count,'reason',p_reason,
      'adjustment_voucher_id',v_voucher,'stock_adjusted',v_voucher IS NOT NULL),
    'اعتماد الجرد وترحيل الفروقات'
  FROM public.app_users WHERE id=v_actor;
END;
$$;

CREATE FUNCTION public.app_close_inventory_count(p_token text,p_count_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid := dalalek_stocktake.require_actor(p_token);
BEGIN
  IF NOT dalalek_stocktake.is_admin(v_actor) THEN
    RAISE EXCEPTION 'لا تملك صلاحية إغلاق الجرد' USING ERRCODE='42501';
  END IF;
  UPDATE public.inventory_counts SET status='closed' WHERE id=p_count_id AND status='approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'يلزم اعتماد الجرد قبل إغلاقه'; END IF;
  INSERT INTO public.audit_log(user_name,action,module,record_id,description)
  SELECT full_name,'close','inventory_counts',p_count_id::text,'إغلاق الجرد المعتمد'
  FROM public.app_users WHERE id=v_actor;
END;
$$;

CREATE FUNCTION public.app_cancel_inventory_count(p_token text,p_count_id uuid,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid := dalalek_stocktake.require_actor(p_token); v_count public.inventory_counts%ROWTYPE; v_actor_name text;
BEGIN
  IF NOT dalalek_stocktake.allowed(v_actor,'cancel') THEN
    RAISE EXCEPTION 'لا تملك صلاحية إلغاء الجرد' USING ERRCODE='42501';
  END IF;
  IF length(btrim(COALESCE(p_reason,'')))<3 THEN RAISE EXCEPTION 'سبب الإلغاء مطلوب'; END IF;
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND OR v_count.status NOT IN ('draft','counting','submitted') THEN RAISE EXCEPTION 'لا يمكن إلغاء الجرد'; END IF;
  UPDATE public.inventory_counts SET status='cancelled',cancelled_by=v_actor,cancel_reason=p_reason,cancelled_at=now()
    WHERE id=p_count_id;
  SELECT username INTO v_actor_name FROM public.app_users WHERE id=v_actor;
  INSERT INTO public.audit_log(user_name,action,module,record_id,old_data,new_data,description)
  VALUES (v_actor_name,'cancel','inventory_counts',p_count_id::text,jsonb_build_object('status',v_count.status),
    jsonb_build_object('status','cancelled','reason',p_reason), 'إلغاء جرد متقدم');
END;
$$;

REVOKE ALL ON FUNCTION dalalek_stocktake.require_actor(text),
  dalalek_stocktake.is_admin(uuid),
  dalalek_stocktake.allowed(uuid,text)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.login_stocktake_account(text,text),
  public.end_stocktake_session(text),
  public.stocktake_account_permissions(text,uuid),
  public.update_stocktake_account_permission(text,uuid,text,boolean),
  public.edit_stocktake_app_account(text,text,jsonb),
  public.read_stocktake_counts(text),
  public.app_start_inventory_count(text,uuid,text,uuid[],text),
  public.app_save_inventory_count_line(text,uuid,uuid,numeric,text),
  public.app_submit_inventory_count(text,uuid),
  public.app_approve_inventory_count(text,uuid,text),
  public.app_close_inventory_count(text,uuid),
  public.app_cancel_inventory_count(text,uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.login_stocktake_account(text,text),
  public.end_stocktake_session(text),
  public.stocktake_account_permissions(text,uuid),
  public.update_stocktake_account_permission(text,uuid,text,boolean),
  public.edit_stocktake_app_account(text,text,jsonb),
  public.read_stocktake_counts(text),
  public.app_start_inventory_count(text,uuid,text,uuid[],text),
  public.app_save_inventory_count_line(text,uuid,uuid,numeric,text),
  public.app_submit_inventory_count(text,uuid),
  public.app_approve_inventory_count(text,uuid,text),
  public.app_close_inventory_count(text,uuid),
  public.app_cancel_inventory_count(text,uuid,text)
  TO anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
