BEGIN;
CREATE OR REPLACE FUNCTION public.require_inventory_admin() RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE v_actor uuid := public.require_app_user_id();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.app_users WHERE id=v_actor AND role='admin' AND is_active) THEN
    RAISE EXCEPTION 'هذه العملية متاحة لمدير النظام فقط' USING ERRCODE='42501';
  END IF;
  RETURN v_actor;
END;
$$;

CREATE FUNCTION public.voucher_numbering_settings(p_year integer)
RETURNS TABLE(voucher_type text, prefix text, start_number bigint, next_number bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.require_inventory_admin();
  RETURN QUERY
  SELECT t.kind,COALESCE(s.prefix,public.default_voucher_prefix(t.kind)),COALESCE(s.start_number,1),COALESCE(s.next_number,1)
  FROM unnest(ARRAY['receipt','issue','return','transfer_wh','transfer_dept']) t(kind)
  LEFT JOIN public.voucher_number_sequences s ON s.voucher_type=t.kind AND s.voucher_year=p_year;
END;
$$;

CREATE FUNCTION public.configure_voucher_numbering(p_type text,p_year integer,p_prefix text,p_start bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_actor uuid := public.require_inventory_admin();
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['receipt','issue','return','transfer_wh','transfer_dept']) t(kind)
    WHERE t.kind<>p_type AND public.default_voucher_prefix(t.kind)=upper(btrim(p_prefix))) THEN
    RAISE EXCEPTION 'هذه البادئة الافتراضية محجوزة لنوع آخر';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dalalek:voucher-numbering',0));
  INSERT INTO public.voucher_number_sequences(voucher_type,voucher_year,prefix,start_number,next_number)
  VALUES(p_type,p_year,upper(btrim(p_prefix)),p_start,p_start)
  ON CONFLICT(voucher_type,voucher_year) DO UPDATE SET prefix=excluded.prefix,start_number=excluded.start_number,
    next_number=greatest(public.voucher_number_sequences.next_number,excluded.start_number);
  INSERT INTO public.audit_log(user_name,action,module,description,new_data)
  SELECT full_name,'update','settings','إعداد تسلسل السندات',
    jsonb_build_object('type',p_type,'year',p_year,'prefix',upper(btrim(p_prefix)),'start',p_start)
  FROM public.app_users WHERE id=v_actor;
END;
$$;

CREATE FUNCTION public.preview_voucher_renumbering(p_type text,p_year integer)
RETURNS TABLE(voucher_id uuid,old_number text,new_number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_prefix text; v_start bigint;
BEGIN
  PERFORM public.require_inventory_admin();
  SELECT s.prefix,s.start_number INTO v_prefix,v_start
  FROM public.voucher_numbering_settings(p_year) s WHERE s.voucher_type=p_type;
  IF NOT FOUND OR p_year IS NULL OR p_year NOT BETWEEN 1900 AND 9999 THEN
    RAISE EXCEPTION 'اختر نوع السند والسنة الصحيحة';
  END IF;
  RETURN QUERY
  SELECT v.id,v.voucher_number,v_prefix||'-'||p_year||'-'||lpad(v.seq::text,greatest(5,length(v.seq::text)),'0')
  FROM (
    SELECT x.id,x.voucher_number,v_start-1+row_number() OVER(ORDER BY x.voucher_date,x.created_at,x.id) AS seq
    FROM public.vouchers x WHERE x.inventory_count_id IS NULL AND x.voucher_type=p_type AND extract(year FROM x.voucher_date)=p_year
  ) v ORDER BY v.seq;
END;
$$;

-- Register only after an operator has restored and reconciled the backup on an isolated database.
CREATE TABLE public.inventory_verified_backups (
  reference text PRIMARY KEY CHECK (length(btrim(reference))>=5),
  verified_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.inventory_verified_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_verified_backups FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.inventory_verified_backups TO service_role;

CREATE FUNCTION public.apply_voucher_renumbering(p_type text,p_year integer,p_preview jsonb,p_backup_reference text,p_confirm boolean)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor uuid := public.require_inventory_admin();
  v_plan jsonb;
  v_row record;
  v_count integer := 0;
BEGIN
  IF p_confirm IS DISTINCT FROM true OR length(btrim(COALESCE(p_backup_reference,''))) < 5 THEN
    RAISE EXCEPTION 'يلزم تأكيد إعادة الترقيم وإدخال مرجع النسخة الاحتياطية المستعادة في الاختبار';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_verified_backups WHERE reference=btrim(p_backup_reference)) THEN
    RAISE EXCEPTION 'مرجع النسخة الاحتياطية غير مسجل بعد اختبار الاستعادة';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('dalalek:voucher-numbering',0));
  PERFORM v.id FROM public.vouchers v WHERE v.inventory_count_id IS NULL AND v.voucher_type=p_type AND extract(year FROM v.voucher_date)=p_year
    ORDER BY v.id FOR UPDATE;
  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.voucher_id),'[]') INTO v_plan
  FROM public.preview_voucher_renumbering(p_type,p_year) p;
  IF v_plan IS DISTINCT FROM
    (SELECT COALESCE(jsonb_agg(p ORDER BY p->>'voucher_id'),'[]') FROM jsonb_array_elements(p_preview) p) THEN
    RAISE EXCEPTION 'تغيّرت المعاينة؛ افتح معاينة جديدة قبل التأكيد';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(v_plan) p(voucher_id uuid,old_number text,new_number text)
    JOIN public.vouchers v ON v.voucher_number=p.new_number AND v.id<>p.voucher_id
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_plan) x WHERE x->>'voucher_id'=v.id::text)
  ) THEN
    RAISE EXCEPTION 'تتعارض الأرقام المقترحة مع سندات خارج المجموعة';
  END IF;
  FOR v_row IN SELECT * FROM jsonb_to_recordset(v_plan) p(voucher_id uuid,old_number text,new_number text)
    WHERE old_number IS DISTINCT FROM new_number LOOP
    UPDATE public.vouchers SET voucher_number='RENUMBER-'||v_row.voucher_id WHERE id=v_row.voucher_id;
  END LOOP;
  FOR v_row IN SELECT * FROM jsonb_to_recordset(v_plan) p(voucher_id uuid,old_number text,new_number text)
    WHERE old_number IS DISTINCT FROM new_number LOOP
    UPDATE public.vouchers SET voucher_number=v_row.new_number, edit_revision=edit_revision+1 WHERE id=v_row.voucher_id;
    UPDATE public.transactions SET transaction_number=v_row.new_number WHERE voucher_id=v_row.voucher_id;
    INSERT INTO public.audit_log(user_name,action,module,record_id,old_data,new_data,description)
    SELECT full_name,'renumber','transactions',v_row.voucher_id::text,
      jsonb_build_object('voucher_number',v_row.old_number),
      jsonb_build_object('voucher_number',v_row.new_number,'backup_reference',btrim(p_backup_reference)),
      'إعادة ترقيم سند تاريخي'
    FROM public.app_users WHERE id=v_actor;
    v_count:=v_count+1;
  END LOOP;
  IF jsonb_array_length(v_plan)>0 THEN
    INSERT INTO public.voucher_number_sequences(voucher_type,voucher_year,prefix,start_number,next_number)
    SELECT p_type,p_year,s.prefix,s.start_number,s.start_number+jsonb_array_length(v_plan)
    FROM public.voucher_numbering_settings(p_year) s WHERE s.voucher_type=p_type
    ON CONFLICT(voucher_type,voucher_year) DO UPDATE
      SET next_number=greatest(public.voucher_number_sequences.next_number,excluded.next_number);
  END IF;
  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.require_inventory_admin() FROM PUBLIC,anon,authenticated;
REVOKE EXECUTE ON FUNCTION public.voucher_numbering_settings(integer),
  public.configure_voucher_numbering(text,integer,text,bigint),public.preview_voucher_renumbering(text,integer),
  public.apply_voucher_renumbering(text,integer,jsonb,text,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.voucher_numbering_settings(integer),
  public.configure_voucher_numbering(text,integer,text,bigint),public.preview_voucher_renumbering(text,integer),
  public.apply_voucher_renumbering(text,integer,jsonb,text,boolean) TO authenticated;
COMMIT;
