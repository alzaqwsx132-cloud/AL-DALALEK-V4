BEGIN;
CREATE TABLE IF NOT EXISTS public.inventory_stock_revisions (
  warehouse_id uuid NOT NULL,
  item_id uuid NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  PRIMARY KEY(warehouse_id,item_id)
);
ALTER TABLE public.inventory_stock_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_stock_revisions FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.track_inventory_stock_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE before_row public.transactions; after_row public.transactions;
BEGIN
  IF TG_OP<>'INSERT' THEN before_row:=OLD; END IF;
  IF TG_OP<>'DELETE' THEN after_row:=NEW; END IF;
  IF TG_OP='UPDATE' AND
       (OLD.item_id,OLD.warehouse_id,OLD.to_warehouse_id,OLD.quantity,OLD.status,OLD.transaction_type) IS NOT DISTINCT FROM
       (NEW.item_id,NEW.warehouse_id,NEW.to_warehouse_id,NEW.quantity,NEW.status,NEW.transaction_type) THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.inventory_stock_revisions(warehouse_id,item_id)
  SELECT DISTINCT location.warehouse_id,location.item_id
  FROM (VALUES
    (before_row.item_id,before_row.warehouse_id,before_row.status,before_row.transaction_type,false),
    (before_row.item_id,before_row.to_warehouse_id,before_row.status,before_row.transaction_type,true),
    (after_row.item_id,after_row.warehouse_id,after_row.status,after_row.transaction_type,false),
    (after_row.item_id,after_row.to_warehouse_id,after_row.status,after_row.transaction_type,true)
  ) AS location(item_id,warehouse_id,status,kind,destination)
  WHERE location.status='approved' AND location.warehouse_id IS NOT NULL
    AND (location.kind='transfer_wh' OR (NOT location.destination AND location.kind IN ('receipt','issue','return')))
  ORDER BY location.item_id,location.warehouse_id
  ON CONFLICT(warehouse_id,item_id) DO UPDATE SET revision=public.inventory_stock_revisions.revision+1;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.track_inventory_stock_revision() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS inventory_stock_revision ON public.transactions;
CREATE TRIGGER inventory_stock_revision AFTER INSERT OR UPDATE OF item_id,warehouse_id,to_warehouse_id,quantity,status,transaction_type OR DELETE
ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.track_inventory_stock_revision();

CREATE TABLE IF NOT EXISTS public.inventory_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
  scope text NOT NULL CHECK (scope IN ('full','partial')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','counting','submitted','approved','closed','cancelled')),
  count_date date NOT NULL DEFAULT CURRENT_DATE,
  notes text,
  created_by uuid NOT NULL REFERENCES public.app_users(id) ON DELETE RESTRICT,
  submitted_by uuid REFERENCES public.app_users(id),
  approved_by uuid REFERENCES public.app_users(id),
  cancelled_by uuid REFERENCES public.app_users(id),
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  approved_at timestamptz,
  cancelled_at timestamptz,
  baseline_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_one_open_count_per_warehouse
  ON public.inventory_counts(warehouse_id) WHERE status IN ('draft','counting','submitted');
ALTER TABLE public.vouchers DROP CONSTRAINT IF EXISTS vouchers_inventory_count_id_fkey;
ALTER TABLE public.vouchers ADD CONSTRAINT vouchers_inventory_count_id_fkey
  FOREIGN KEY (inventory_count_id) REFERENCES public.inventory_counts(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS vouchers_one_adjustment_per_count ON public.vouchers(inventory_count_id) WHERE inventory_count_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inventory_counts_created_at ON public.inventory_counts(created_at DESC);

CREATE TABLE IF NOT EXISTS public.inventory_count_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id uuid NOT NULL REFERENCES public.inventory_counts(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
  expected_quantity numeric NOT NULL CHECK (expected_quantity BETWEEN 0 AND 999999999999 AND expected_quantity=trunc(expected_quantity)),
  counted_quantity numeric CHECK (counted_quantity IS NULL OR (counted_quantity BETWEEN 0 AND 999999999999 AND counted_quantity=trunc(counted_quantity))),
  base_unit text NOT NULL,
  stock_revision bigint NOT NULL,
  notes text,
  counted_by uuid REFERENCES public.app_users(id),
  counted_at timestamptz,
  UNIQUE(count_id, item_id)
);
CREATE INDEX IF NOT EXISTS inventory_count_lines_count_id ON public.inventory_count_lines(count_id);

ALTER TABLE public.inventory_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_count_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.inventory_counts, public.inventory_count_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.inventory_counts, public.inventory_count_lines TO authenticated;

DROP POLICY IF EXISTS inventory_counts_read ON public.inventory_counts;
CREATE POLICY inventory_counts_read ON public.inventory_counts FOR SELECT TO authenticated
  USING (public.current_app_user_id() IS NOT NULL
     AND public.inventory_permission('balances', 'view'));
DROP POLICY IF EXISTS inventory_count_lines_read ON public.inventory_count_lines;
CREATE POLICY inventory_count_lines_read ON public.inventory_count_lines FOR SELECT TO authenticated
  USING (public.current_app_user_id() IS NOT NULL
     AND public.inventory_permission('balances', 'view')
     AND EXISTS (SELECT 1 FROM public.inventory_counts c WHERE c.id = count_id));

CREATE OR REPLACE FUNCTION public.start_inventory_count(
  p_warehouse_id uuid, p_scope text, p_item_ids uuid[] DEFAULT NULL, p_notes text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := public.require_app_user_id();
  v_id uuid;
  v_items integer;
BEGIN
  IF NOT public.user_can(v_actor,'balances','add') THEN
    RAISE EXCEPTION 'لا تملك صلاحية بدء الجرد' USING ERRCODE='42501';
  END IF;
  IF p_scope NOT IN ('full','partial') THEN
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

CREATE OR REPLACE FUNCTION public.save_inventory_count_line(
  p_count_id uuid, p_item_id uuid, p_quantity numeric, p_notes text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_actor uuid := public.require_app_user_id(); v_count public.inventory_counts%ROWTYPE;
BEGIN
  IF NOT (public.user_can(v_actor,'balances','edit') OR public.user_can(v_actor,'balances','add')) THEN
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

CREATE OR REPLACE FUNCTION public.submit_inventory_count(p_count_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid := public.require_app_user_id(); v_count public.inventory_counts%ROWTYPE;
BEGIN
  IF NOT (public.user_can(v_actor,'balances','edit') OR public.user_can(v_actor,'balances','add')) THEN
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

CREATE OR REPLACE FUNCTION public.approve_inventory_count(p_count_id uuid, p_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_actor uuid := public.require_app_user_id();
  v_count public.inventory_counts%ROWTYPE;
  v_diff_count integer;
  v_voucher uuid;
  v_number text;
BEGIN
  PERFORM public.require_inventory_admin();
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الجرد غير موجود'; END IF;
  IF v_count.status IN ('approved','closed') THEN RETURN; END IF;
  IF v_count.status<>'submitted' THEN RAISE EXCEPTION 'الجرد غير جاهز للاعتماد'; END IF;

  -- Same keys and sort order used by voucher approval, cancellation and edits.
  PERFORM pg_advisory_xact_lock(hashtextextended(keys.key,0))
  FROM (SELECT 'w:'||l.item_id||':'||v_count.warehouse_id AS key
        FROM public.inventory_count_lines l WHERE l.count_id=p_count_id ORDER BY 1) keys;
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
  SELECT full_name,'approve','balances',p_count_id::text,
    jsonb_build_object('status','submitted'),
    jsonb_build_object('status','approved','difference_lines',v_diff_count,'reason',p_reason,
      'adjustment_voucher_id',v_voucher,'stock_adjusted',v_voucher IS NOT NULL),
    'اعتماد الجرد وترحيل الفروقات'
  FROM public.app_users WHERE id=v_actor;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_inventory_count(p_count_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_actor uuid := public.require_app_user_id();
BEGIN
  IF NOT public.inventory_permission('balances','approve') THEN
    RAISE EXCEPTION 'لا تملك صلاحية إغلاق الجرد' USING ERRCODE='42501';
  END IF;
  UPDATE public.inventory_counts SET status='closed' WHERE id=p_count_id AND status='approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'يلزم اعتماد الجرد قبل إغلاقه'; END IF;
  INSERT INTO public.audit_log(user_name,action,module,record_id,description)
  SELECT full_name,'close','balances',p_count_id::text,'إغلاق الجرد المعتمد'
  FROM public.app_users WHERE id=v_actor;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_inventory_count(p_count_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid := public.require_app_user_id(); v_count public.inventory_counts%ROWTYPE; v_actor_name text;
BEGIN
  IF NOT public.user_can(v_actor,'balances','approve') THEN
    RAISE EXCEPTION 'لا تملك صلاحية إلغاء الجرد' USING ERRCODE='42501';
  END IF;
  IF length(btrim(COALESCE(p_reason,'')))<3 THEN RAISE EXCEPTION 'سبب الإلغاء مطلوب'; END IF;
  SELECT * INTO v_count FROM public.inventory_counts WHERE id=p_count_id FOR UPDATE;
  IF NOT FOUND OR v_count.status NOT IN ('draft','counting','submitted') THEN RAISE EXCEPTION 'لا يمكن إلغاء الجرد'; END IF;
  UPDATE public.inventory_counts SET status='cancelled',cancelled_by=v_actor,cancel_reason=p_reason,cancelled_at=now()
    WHERE id=p_count_id;
  SELECT username INTO v_actor_name FROM public.app_users WHERE id=v_actor;
  INSERT INTO public.audit_log(user_name,action,module,record_id,old_data,new_data,description)
  VALUES (v_actor_name,'cancel','balances',p_count_id::text,jsonb_build_object('status',v_count.status),
    jsonb_build_object('status','cancelled','reason',p_reason), 'إلغاء جرد متقدم');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.start_inventory_count(uuid,text,uuid[],text) FROM PUBLIC,anon;
REVOKE EXECUTE ON FUNCTION public.save_inventory_count_line(uuid,uuid,numeric,text) FROM PUBLIC,anon;
REVOKE EXECUTE ON FUNCTION public.submit_inventory_count(uuid) FROM PUBLIC,anon;
REVOKE EXECUTE ON FUNCTION public.approve_inventory_count(uuid,text) FROM PUBLIC,anon;
REVOKE EXECUTE ON FUNCTION public.cancel_inventory_count(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.start_inventory_count(uuid,text,uuid[],text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_inventory_count_line(uuid,uuid,numeric,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_inventory_count(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_inventory_count(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_inventory_count(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.protect_inventory_adjustment() RETURNS trigger
LANGUAGE plpgsql SET search_path=''
AS $$
BEGIN
  RAISE EXCEPTION 'هذا السند مرتبط بجرد معتمد. استخدم جلسة جرد جديدة لأي تسوية لاحقة.';
END;
$$;
DROP TRIGGER IF EXISTS protect_inventory_adjustment ON public.vouchers;
CREATE TRIGGER protect_inventory_adjustment BEFORE UPDATE OR DELETE ON public.vouchers
FOR EACH ROW WHEN (OLD.inventory_count_id IS NOT NULL) EXECUTE FUNCTION public.protect_inventory_adjustment();

REVOKE EXECUTE ON FUNCTION public.close_inventory_count(uuid),public.protect_inventory_adjustment() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.close_inventory_count(uuid) TO authenticated;
COMMIT;
