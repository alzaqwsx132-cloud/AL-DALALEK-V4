BEGIN;
-- Numbers that were already issued by count: kept with the receiving department, no stock movement.
-- The one-time data link for استلام وتسليم محافظات was applied directly to the live database on 2026-12-30.
ALTER TABLE inventory_internal.dablak_existing
  ADD COLUMN department_id uuid REFERENCES public.departments(id),
  ADD COLUMN issued_at timestamptz;

DO $do$
DECLARE cols text;
BEGIN
  SELECT string_agg('r.'||quote_ident(attname),',' ORDER BY attnum) INTO cols FROM pg_attribute
  WHERE attrelid='inventory_internal.dablak_rows'::regclass AND attnum>0
    AND attname NOT IN ('bundle_number','serial_from','serial_to','bundle_key','paper_first','paper_last');
  EXECUTE format($v$CREATE OR REPLACE VIEW inventory_internal.dablak_rows AS %s UNION ALL
    SELECT %s, e.dablak_number,e.serial_from,e.serial_to,
      inventory_internal.dablak_numeric(e.dablak_number),
      inventory_internal.dablak_numeric(e.serial_from),
      inventory_internal.dablak_numeric(e.serial_to)
    FROM inventory_internal.dablak_existing e
    CROSS JOIN LATERAL jsonb_populate_record(NULL::public.transactions, jsonb_build_object(
      'id',md5('dablak_legacy_issue:'||e.seq)::uuid,'item_id',e.item_id,'warehouse_id',e.warehouse_id,
      'department_id',e.department_id,'quantity',1,'transaction_type','issue','status','approved','created_at',e.issued_at)) r
    WHERE e.department_id IS NOT NULL$v$,
    rtrim(pg_get_viewdef('inventory_internal.dablak_rows'::regclass),';'), cols);
END $do$;
COMMIT;
