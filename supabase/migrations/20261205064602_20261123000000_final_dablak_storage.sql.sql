/*
# Final dablak storage warehouse

1. Purpose
- Marks the "المنتهي والمفقود" warehouse as the final/permanent dablak storage
  via `warehouses.dablak_final_storage` (matched by name, id-independent).
- Blocks any issue or warehouse-transfer whose source is that warehouse,
  even when the voucher save function is called directly (BEFORE trigger).

2. Security
- Trigger function is SECURITY DEFINER, revoked from all roles.
*/
ALTER TABLE public.warehouses ADD COLUMN IF NOT EXISTS dablak_final_storage boolean NOT NULL DEFAULT false;
UPDATE public.warehouses SET dablak_final_storage = true
WHERE regexp_replace(btrim(name), '[[:space:]]+', ' ', 'g') IN ('المنتهي والمفقود', 'مستودع المنتهي والمفقود');

CREATE OR REPLACE FUNCTION inventory_internal.block_final_dablak_departure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status <> 'cancelled' AND NEW.transaction_type IN ('issue','transfer_wh')
    AND NEW.notes LIKE '%⟦بيانات الدبلك⟧%' AND EXISTS (
      SELECT FROM public.warehouses w WHERE w.id = NEW.warehouse_id AND
        (w.dablak_final_storage OR regexp_replace(btrim(w.name), '[[:space:]]+', ' ', 'g') IN ('المنتهي والمفقود','مستودع المنتهي والمفقود'))
    ) THEN
    RAISE EXCEPTION 'لا يمكن صرف الدبلك أو تحويله من مستودع المنتهي والمفقود.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION inventory_internal.block_final_dablak_departure() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS block_final_dablak_departure ON public.transactions;
CREATE TRIGGER block_final_dablak_departure BEFORE INSERT OR UPDATE OF status, notes, warehouse_id, transaction_type ON public.transactions
FOR EACH ROW EXECUTE FUNCTION inventory_internal.block_final_dablak_departure();
NOTIFY pgrst, 'reload schema';