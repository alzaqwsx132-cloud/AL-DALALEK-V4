-- Manual activation draft. Do NOT run before independent backup and restore verification.
-- Target: verified AL-DALALEK V4 database only. Review the permanent guard gaps first.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.transactions, public.warehouses IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  final_ids uuid[] := ARRAY['77ae2aa6-e0ff-4155-b6c1-c20f1e57f784'::uuid,'91f10df7-c95e-44b3-a235-2695243301c4'::uuid];
  changed integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id=final_ids[1] AND name='منتهي مستخدم')
     OR NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id=final_ids[2] AND name='المفقود من الاقسام') THEN
    RAISE EXCEPTION 'Warehouse identity mismatch; stop';
  END IF;
  -- Historical audit on 2026-12-05 found no parseable serialized approved returns.
  -- Do not guess historical identities or silently backfill if the state changes.
  IF EXISTS (SELECT 1 FROM public.transactions t WHERE t.warehouse_id=ANY(final_ids)
    AND t.transaction_type='return' AND t.status='approved'
    AND inventory_internal.dablak_parts(t.notes) IS NOT NULL) THEN
    RAISE EXCEPTION 'New serialized historical returns require review before activation';
  END IF;
  UPDATE public.warehouses SET dablak_final_storage=true WHERE id=ANY(final_ids);
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>2 THEN RAISE EXCEPTION 'Expected two warehouses'; END IF;
END $$;
SELECT id,name,dablak_final_storage FROM public.warehouses ORDER BY name;
-- Deliberately rollback: this is a review-only draft, not an activation.
ROLLBACK;
