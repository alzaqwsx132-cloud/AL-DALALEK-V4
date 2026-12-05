/*
# Dablak bulk tracking — serialized bundle infrastructure

1. Purpose
- Adds the internal engine that treats each dablak (bundle) as a serialized
  stock unit parsed from transaction notes, and blocks inconsistent stock moves.

2. New objects (schema `inventory_internal`, not exposed via Data API)
- `dablak_parts(p_notes)` — parses the bundle block from notes.
- `dablak_numeric(p_text)` — converts Arabic-Indic digits to numeric.
- `dablak_rows` view — one row per serialized transaction line with bundle number + serial range.
- `dablak_positions` view — balance (0/1) per item+bundle per warehouse/department.
- `dablak_check_queue` + `dablak_item_lock` — serialization & deferred validation.
- `dablak_check_item()` — deferred constraint-trigger validator: rejects duplicate
  bundle numbers, overlapping serial ranges, issues without matching approved
  receipt, unavailable bundles, and untagged stock overdraft for serialized items.
- `dablak_queue_check()` — queues items for deferred validation on writes.

3. Public functions
- `dablak_bulk_ready()` — liveness probe returning true.
- `dablak_available_for_issue(item, warehouse, number?)` — lists bundles available
  for issue from a warehouse, permission-checked.

4. Security
- All internal objects are revoked from PUBLIC/anon/authenticated.
- Only the two public helper functions are executable by anon+authenticated.
*/
CREATE SCHEMA IF NOT EXISTS inventory_internal;

CREATE FUNCTION inventory_internal.dablak_parts(p_notes text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
  SELECT regexp_match(p_notes,
    '(?:^|\n\n)⟦بيانات الدبلك⟧\nرقم الدبلك: ([0-9٠-٩۰-۹]{1,100})\nالتسلسل من: ([0-9٠-٩۰-۹]{1,100})\nالتسلسل إلى: ([0-9٠-٩۰-۹]{1,100})$')
$$;

CREATE FUNCTION inventory_internal.dablak_numeric(p_text text) RETURNS numeric
LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
  SELECT translate(p_text,'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789')::numeric
$$;

CREATE INDEX IF NOT EXISTS transactions_dablak_by_item ON public.transactions(item_id)
  WHERE notes LIKE '%⟦بيانات الدبلك⟧%';

CREATE OR REPLACE VIEW inventory_internal.dablak_rows AS
SELECT t.*, fields[1] AS bundle_number, fields[2] AS serial_from, fields[3] AS serial_to,
  inventory_internal.dablak_numeric(fields[1]) AS bundle_key,
  inventory_internal.dablak_numeric(fields[2]) AS paper_first,
  inventory_internal.dablak_numeric(fields[3]) AS paper_last
FROM public.transactions t
CROSS JOIN LATERAL (SELECT inventory_internal.dablak_parts(t.notes) AS fields) p
WHERE t.notes LIKE '%⟦بيانات الدبلك⟧%' AND fields IS NOT NULL AND t.status <> 'cancelled';

CREATE OR REPLACE VIEW inventory_internal.dablak_positions AS
SELECT t.item_id,t.bundle_key,m.kind,m.location,SUM(m.delta) AS balance
FROM inventory_internal.dablak_rows t
CROSS JOIN LATERAL (VALUES
  ('warehouse', t.warehouse_id, CASE t.transaction_type WHEN 'receipt' THEN 1 WHEN 'return' THEN 1 WHEN 'issue' THEN -1 WHEN 'transfer_wh' THEN -1 END),
  ('warehouse', t.to_warehouse_id, CASE WHEN t.transaction_type='transfer_wh' THEN 1 END),
  ('department',t.department_id,CASE t.transaction_type WHEN 'issue' THEN 1 WHEN 'return' THEN -1 WHEN 'transfer_dept' THEN -1 END),
  ('department',t.to_department_id,CASE WHEN t.transaction_type='transfer_dept' THEN 1 END)
) m(kind,location,delta)
WHERE t.status='approved' AND m.location IS NOT NULL AND m.delta IS NOT NULL
GROUP BY t.item_id,t.bundle_key,m.kind,m.location;

CREATE TABLE IF NOT EXISTS inventory_internal.dablak_check_queue (
  transaction_id bigint NOT NULL,
  item_id uuid NOT NULL,
  PRIMARY KEY (transaction_id,item_id)
);
CREATE TABLE IF NOT EXISTS inventory_internal.dablak_item_lock (item_id uuid PRIMARY KEY);
REVOKE ALL ON inventory_internal.dablak_rows,inventory_internal.dablak_positions,
  inventory_internal.dablak_check_queue,inventory_internal.dablak_item_lock FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION inventory_internal.dablak_check_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE conflict_number text;
BEGIN
  INSERT INTO inventory_internal.dablak_item_lock(item_id) VALUES(NEW.item_id)
  ON CONFLICT (item_id) DO UPDATE SET item_id=EXCLUDED.item_id;

  SELECT min(t.bundle_number) INTO conflict_number
  FROM inventory_internal.dablak_rows t
  WHERE t.item_id=NEW.item_id AND t.transaction_type='receipt'
  GROUP BY t.bundle_key HAVING count(*)>1 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'رقم الدبلك % مكرر للمادة نفسها.',conflict_number;
  END IF;

  SELECT bundle_number INTO conflict_number FROM (
    SELECT bundle_number,paper_first,
      max(paper_last) OVER (ORDER BY paper_first,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end
    FROM inventory_internal.dablak_rows
    WHERE item_id=NEW.item_id AND transaction_type='receipt'
  ) ordered WHERE paper_first <= previous_end LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'تسلسل الدبلك % يتداخل مع أوراق دبلك آخر للمادة نفسها.',conflict_number;
  END IF;

  SELECT t.bundle_number INTO conflict_number
  FROM inventory_internal.dablak_rows t
  WHERE t.item_id=NEW.item_id AND t.status='approved' AND t.transaction_type<>'receipt'
    AND NOT EXISTS (
      SELECT FROM inventory_internal.dablak_rows r
      WHERE r.item_id=t.item_id AND r.bundle_key=t.bundle_key AND r.transaction_type='receipt'
        AND r.status='approved' AND (r.paper_first,r.paper_last)=(t.paper_first,t.paper_last)
    )
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'الدبلك % ليس له إدخال معتمد يطابق تسلسله.',conflict_number;
  END IF;

  SELECT p.bundle_key::text INTO conflict_number FROM inventory_internal.dablak_positions p
  WHERE p.item_id=NEW.item_id AND p.balance NOT IN (0,1) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'الدبلك % غير متاح في الموقع المحدد أو سبق نقله منه.',conflict_number;
  END IF;

  IF EXISTS (
    SELECT FROM (
      SELECT kind,location,sum(balance) AS tracked
      FROM inventory_internal.dablak_positions WHERE item_id=NEW.item_id
      GROUP BY kind,location HAVING sum(balance)>0
    ) count_by_location
    WHERE tracked > COALESCE(CASE kind
      WHEN 'warehouse' THEN (SELECT balance FROM public.warehouse_stock_balances b WHERE b.item_id=NEW.item_id AND b.warehouse_id=location)
      WHEN 'department' THEN (SELECT balance FROM public.department_stock_balances b WHERE b.item_id=NEW.item_id AND b.department_id=location)
    END,0)
  ) THEN
    RAISE EXCEPTION 'لا يكفي الرصيد غير المسلسل لهذه الحركة. اختر الدبالك المتاحة بأرقامها.';
  END IF;

  DELETE FROM inventory_internal.dablak_check_queue
  WHERE transaction_id=NEW.transaction_id AND item_id=NEW.item_id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS dablak_verify_final_item_state ON inventory_internal.dablak_check_queue;
CREATE CONSTRAINT TRIGGER dablak_verify_final_item_state
  AFTER INSERT ON inventory_internal.dablak_check_queue
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_internal.dablak_check_item();

CREATE OR REPLACE FUNCTION inventory_internal.dablak_queue_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE affected uuid;
DECLARE fields text[];
BEGIN
  IF TG_OP<>'DELETE' AND NEW.status<>'cancelled' AND NEW.notes LIKE '%⟦بيانات الدبلك⟧%' THEN
    fields:=inventory_internal.dablak_parts(NEW.notes);
    IF fields IS NULL OR inventory_internal.dablak_numeric(fields[3]) < inventory_internal.dablak_numeric(fields[2]) THEN
      RAISE EXCEPTION 'بيانات الدبلك غير صالحة. تأكد من الرقم وبداية التسلسل ونهايته.';
    END IF;
    IF NEW.quantity<>1 THEN RAISE EXCEPTION 'يُسجل كل دبلك بكمية قطعة واحدة.'; END IF;
  END IF;

  FOR affected IN SELECT DISTINCT candidate FROM unnest(ARRAY[
     CASE WHEN TG_OP<>'INSERT' THEN OLD.item_id END,CASE WHEN TG_OP<>'DELETE' THEN NEW.item_id END
  ]) AS ids(candidate) WHERE candidate IS NOT NULL ORDER BY candidate LOOP
    IF (TG_OP<>'INSERT' AND OLD.notes LIKE '%⟦بيانات الدبلك⟧%')
      OR (TG_OP<>'DELETE' AND NEW.notes LIKE '%⟦بيانات الدبلك⟧%')
      OR EXISTS (SELECT FROM inventory_internal.dablak_rows WHERE item_id=affected) THEN
      INSERT INTO inventory_internal.dablak_check_queue VALUES(txid_current(),affected) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS dablak_verify_stock_changes ON public.transactions;
CREATE TRIGGER dablak_verify_stock_changes
AFTER INSERT OR DELETE OR UPDATE OF item_id,notes,quantity,status,transaction_type,warehouse_id,
  to_warehouse_id,department_id,to_department_id ON public.transactions
FOR EACH ROW EXECUTE FUNCTION inventory_internal.dablak_queue_check();

CREATE OR REPLACE FUNCTION public.dablak_bulk_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT true $$;

CREATE OR REPLACE FUNCTION public.dablak_available_for_issue(p_item uuid,p_warehouse uuid,p_number text DEFAULT NULL)
RETURNS TABLE(dablak_number text,serial_from text,serial_to text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=COALESCE(dalalek_stocktake.record_actor(),public.current_app_user_id());
DECLARE bundle_filter numeric;
BEGIN
  IF actor IS NULL OR NOT dalalek_stocktake.visibility(actor,p_item,'items')
     OR (public.user_can(actor,'transactions','add','issue') OR public.user_can(actor,'transactions','edit','issue')) IS NOT TRUE THEN
    RAISE EXCEPTION 'لا تملك صلاحية اختيار دبالك هذه المادة.' USING ERRCODE='42501';
  END IF;

  IF NULLIF(btrim(p_number),'') IS NOT NULL THEN
    IF btrim(p_number) !~ '^[0-9٠-٩۰-۹]{1,100}$' THEN RAISE EXCEPTION 'رقم الدبلك غير صالح.'; END IF;
    bundle_filter:=inventory_internal.dablak_numeric(btrim(p_number));
  END IF;

  RETURN QUERY
  SELECT r.bundle_number,r.serial_from,r.serial_to
  FROM inventory_internal.dablak_rows r
  JOIN inventory_internal.dablak_positions p USING(item_id,bundle_key)
  WHERE r.item_id=p_item AND p.location=p_warehouse AND p.kind='warehouse' AND p.balance=1
    AND r.transaction_type='receipt' AND r.status='approved'
    AND (bundle_filter IS NULL OR r.bundle_key=bundle_filter)
    AND NOT EXISTS (
      SELECT FROM inventory_internal.dablak_rows x WHERE x.item_id=r.item_id AND x.bundle_key=r.bundle_key
        AND x.transaction_type='receipt' AND x.status='approved' AND x.id<>r.id
    )
  ORDER BY r.bundle_key LIMIT 50;
END;
$$;

REVOKE ALL ON FUNCTION inventory_internal.dablak_parts(text),inventory_internal.dablak_numeric(text),
  inventory_internal.dablak_check_item(),inventory_internal.dablak_queue_check(),
  public.dablak_bulk_ready(),public.dablak_available_for_issue(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.dablak_bulk_ready(),public.dablak_available_for_issue(uuid,uuid,text) TO anon,authenticated;
NOTIFY pgrst,'reload schema';