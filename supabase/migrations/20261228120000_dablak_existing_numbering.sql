BEGIN;
-- Numbers for stock that was already entered as a plain count. No stock movement is created.
CREATE TABLE inventory_internal.dablak_existing (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES public.items(id),
  warehouse_id uuid NOT NULL REFERENCES public.warehouses(id),
  dablak_number text NOT NULL CHECK (dablak_number ~ '^[0-9٠-٩۰-۹]{1,100}$'),
  serial_from text NOT NULL CHECK (serial_from ~ '^[0-9٠-٩۰-۹]{1,100}$'),
  serial_to text NOT NULL CHECK (serial_to ~ '^[0-9٠-٩۰-۹]{1,100}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE inventory_internal.dablak_existing ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON inventory_internal.dablak_existing FROM PUBLIC,anon,authenticated;

-- Expose each registered number to the existing checks as an approved receipt line.
DO $do$
DECLARE cols text; extra text;
BEGIN
  SELECT string_agg(quote_ident(attname),',' ORDER BY attnum) INTO cols FROM pg_attribute
  WHERE attrelid='inventory_internal.dablak_rows'::regclass AND attnum>0
    AND attname NOT IN ('bundle_number','serial_from','serial_to','bundle_key','paper_first','paper_last');
  extra:='bundle_number,serial_from,serial_to,bundle_key,paper_first,paper_last';
  EXECUTE format($v$CREATE OR REPLACE VIEW inventory_internal.dablak_rows AS
    %s UNION ALL
    SELECT %s, e.dablak_number,e.serial_from,e.serial_to,
      inventory_internal.dablak_numeric(e.dablak_number),
      inventory_internal.dablak_numeric(e.serial_from),
      inventory_internal.dablak_numeric(e.serial_to)
    FROM inventory_internal.dablak_existing e
    CROSS JOIN LATERAL jsonb_populate_record(NULL::public.transactions, jsonb_build_object(
      'id',md5('dablak_existing:'||e.seq)::uuid,'item_id',e.item_id,'warehouse_id',e.warehouse_id,'quantity',1,
      'transaction_type','receipt','status','approved','created_at',e.created_at)) r$v$,
    rtrim(pg_get_viewdef('inventory_internal.dablak_rows'::regclass),';'),
    (SELECT string_agg('r.'||c,',') FROM unnest(string_to_array(cols,',')) c));
END $do$;

CREATE FUNCTION inventory_internal.dablak_numbering_actor(p_item uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=COALESCE(dalalek_stocktake.record_actor(),public.current_app_user_id());
BEGIN
  IF actor IS NULL OR NOT dalalek_stocktake.visibility(actor,p_item,'items')
     OR public.user_can(actor,'transactions','add','receipt') IS NOT TRUE THEN
    RAISE EXCEPTION 'لا تملك صلاحية ترقيم دبالك هذه المادة.' USING ERRCODE='42501';
  END IF;
  RETURN actor;
END $$;
REVOKE ALL ON FUNCTION inventory_internal.dablak_numbering_actor(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.dablak_unnumbered_count(p_item uuid,p_warehouse uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM inventory_internal.dablak_numbering_actor(p_item);
  RETURN COALESCE((SELECT balance FROM public.warehouse_stock_balances WHERE item_id=p_item AND warehouse_id=p_warehouse),0)
    - COALESCE((SELECT sum(balance) FROM inventory_internal.dablak_positions WHERE item_id=p_item AND kind='warehouse' AND location=p_warehouse),0);
END $$;

CREATE FUNCTION public.dablak_register_existing(p_item uuid,p_warehouse uuid,p_bundles jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=inventory_internal.dablak_numbering_actor(p_item); added integer;
BEGIN
  IF jsonb_array_length(p_bundles) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'الدفعة من 1 إلى 5000 دبلك.'; END IF;
  -- Same lock the voucher checks take, so approvals cannot race with numbering.
  INSERT INTO inventory_internal.dablak_item_lock(item_id) VALUES(p_item)
  ON CONFLICT (item_id) DO UPDATE SET item_id=EXCLUDED.item_id;
  INSERT INTO inventory_internal.dablak_existing(item_id,warehouse_id,dablak_number,serial_from,serial_to,created_by)
  SELECT p_item,p_warehouse,b->>'dablakNumber',b->>'serialFrom',b->>'serialTo',actor
  FROM jsonb_array_elements(p_bundles) b;
  GET DIAGNOSTICS added = ROW_COUNT;
  IF EXISTS (SELECT FROM inventory_internal.dablak_existing WHERE item_id=p_item
    AND inventory_internal.dablak_numeric(serial_to)<inventory_internal.dablak_numeric(serial_from)) THEN
    RAISE EXCEPTION 'نهاية التسلسل أصغر من بدايته.';
  END IF;
  -- Runs the existing duplicate, overlap and stock-limit checks at commit.
  INSERT INTO inventory_internal.dablak_check_queue(transaction_id,item_id) VALUES(-1,p_item) ON CONFLICT DO NOTHING;
  RETURN added;
END $$;

CREATE FUNCTION public.dablak_unregister_existing(p_item uuid,p_number text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE k numeric;
BEGIN
  PERFORM inventory_internal.dablak_numbering_actor(p_item);
  IF btrim(p_number) !~ '^[0-9٠-٩۰-۹]{1,100}$' THEN RAISE EXCEPTION 'رقم الدبلك غير صالح.'; END IF;
  k:=inventory_internal.dablak_numeric(btrim(p_number));
  INSERT INTO inventory_internal.dablak_item_lock(item_id) VALUES(p_item)
  ON CONFLICT (item_id) DO UPDATE SET item_id=EXCLUDED.item_id;
  IF EXISTS (SELECT FROM inventory_internal.dablak_rows r JOIN public.transactions t ON t.id=r.id WHERE r.item_id=p_item AND r.bundle_key=k) THEN
    RAISE EXCEPTION 'لا يمكن حذف رقم له سندات.';
  END IF;
  DELETE FROM inventory_internal.dablak_existing WHERE item_id=p_item AND inventory_internal.dablak_numeric(dablak_number)=k;
  IF NOT FOUND THEN RAISE EXCEPTION 'هذا الرقم غير مسجل في الترقيم.'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.dablak_unnumbered_count(uuid,uuid),public.dablak_register_existing(uuid,uuid,jsonb),public.dablak_unregister_existing(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dablak_unnumbered_count(uuid,uuid),public.dablak_register_existing(uuid,uuid,jsonb),public.dablak_unregister_existing(uuid,text) TO anon,authenticated;
COMMIT;
