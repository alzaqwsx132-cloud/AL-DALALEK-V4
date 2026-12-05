BEGIN;

-- Lock the source while seeding the permanent register and installing its triggers.
LOCK TABLE public.transactions IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE inventory_internal.retired_dablak (
  item_id uuid NOT NULL,
  bundle_key numeric NOT NULL,
  PRIMARY KEY (item_id, bundle_key)
);
REVOKE ALL ON inventory_internal.retired_dablak FROM PUBLIC, anon, authenticated;

INSERT INTO inventory_internal.retired_dablak
SELECT DISTINCT r.item_id, r.bundle_key
FROM inventory_internal.dablak_rows r JOIN public.warehouses w ON w.id = r.warehouse_id
WHERE r.transaction_type = 'return' AND r.status = 'approved'
  AND (w.dablak_final_storage OR regexp_replace(btrim(w.name), '[[:space:]]+', ' ', 'g') IN ('المنتهي والمفقود','مستودع المنتهي والمفقود'));

CREATE FUNCTION inventory_internal.check_issue_or_retire() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE parts text[]; bundle numeric; old_outgoing integer := 0;
BEGIN
  IF NEW.status = 'cancelled' OR NEW.transaction_type NOT IN ('return','issue') THEN RETURN NEW; END IF;
  parts := inventory_internal.dablak_parts(NEW.notes);
  IF parts IS NULL THEN RETURN NEW; END IF;
  bundle := inventory_internal.dablak_numeric(parts[1]);
  INSERT INTO inventory_internal.dablak_item_lock VALUES (NEW.item_id)
    ON CONFLICT (item_id) DO UPDATE SET item_id = EXCLUDED.item_id;
  IF NEW.transaction_type = 'return' THEN
    IF NEW.status = 'approved' AND EXISTS (SELECT FROM public.warehouses w WHERE w.id = NEW.warehouse_id AND
      (w.dablak_final_storage OR regexp_replace(btrim(w.name), '[[:space:]]+', ' ', 'g') IN ('المنتهي والمفقود','مستودع المنتهي والمفقود'))) THEN
      INSERT INTO inventory_internal.retired_dablak VALUES (NEW.item_id,bundle) ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'approved' AND OLD.transaction_type = 'issue' AND OLD.item_id = NEW.item_id AND OLD.warehouse_id = NEW.warehouse_id AND
       inventory_internal.dablak_numeric((inventory_internal.dablak_parts(OLD.notes))[1]) = bundle THEN old_outgoing := 1; END IF;
    IF OLD.status = 'approved' AND NEW.status = 'approved' AND OLD.transaction_type = 'issue' AND
      (OLD.item_id,OLD.warehouse_id,OLD.department_id,OLD.voucher_id,inventory_internal.dablak_parts(OLD.notes)) IS NOT DISTINCT FROM
      (NEW.item_id,NEW.warehouse_id,NEW.department_id,NEW.voucher_id,parts) THEN RETURN NEW; END IF;
  END IF;
  IF EXISTS (SELECT FROM inventory_internal.retired_dablak WHERE item_id = NEW.item_id AND bundle_key = bundle) THEN
    RAISE EXCEPTION 'الدبلك % مسترجع إلى المنتهي والمفقود ولا يمكن صرفه مجددًا.',parts[1];
  END IF;
  IF EXISTS (SELECT FROM inventory_internal.dablak_rows r WHERE r.voucher_id=NEW.voucher_id AND r.id<>NEW.id
      AND r.item_id=NEW.item_id AND r.bundle_key=bundle) THEN
    RAISE EXCEPTION 'رقم الدبلك % مكرر في السند.',parts[1];
  END IF;
  IF COALESCE((SELECT p.balance FROM inventory_internal.dablak_positions p WHERE p.item_id=NEW.item_id AND p.bundle_key=bundle
     AND p.kind='warehouse' AND p.location=NEW.warehouse_id),0) + old_outgoing <> 1 THEN
    RAISE EXCEPTION 'الدبلك % غير متاح في مستودع الصرف.',parts[1];
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION inventory_internal.check_issue_or_retire() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER check_issue_or_retire BEFORE INSERT OR UPDATE OF item_id,status,notes,warehouse_id,department_id,voucher_id,transaction_type
ON public.transactions FOR EACH ROW EXECUTE FUNCTION inventory_internal.check_issue_or_retire();
CREATE FUNCTION public.dablak_issue_guard_ready() RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$ SELECT true $$;
REVOKE ALL ON FUNCTION public.dablak_issue_guard_ready() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dablak_issue_guard_ready() TO anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
