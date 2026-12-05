-- REVIEW ONLY. Do not execute on production before independent restore-tested backup.
-- Preserve the existing authorization semantics, optimize the active admin case.
-- No business data changes; do not disable RLS or broaden grants.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
DO $check$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.app_users u CROSS JOIN public.vouchers v
    WHERE u.is_active AND u.role='admin'
      AND dalalek_stocktake.voucher_visible(u.id,v.id,v.department_id,v.to_department_id) IS DISTINCT FROM true
  ) THEN RAISE EXCEPTION 'Admin visibility semantics mismatch; stop'; END IF;
END
$check$;
CREATE OR REPLACE FUNCTION dalalek_stocktake.voucher_visible(p_actor uuid,p_voucher uuid,p_from uuid,p_to uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.app_users u WHERE u.id=p_actor AND u.is_active AND u.role='admin') THEN
    RETURN true;
  END IF;
  RETURN (p_from IS NULL OR dalalek_stocktake.visibility(p_actor,p_from,'departments'))
    AND (p_to IS NULL OR dalalek_stocktake.visibility(p_actor,p_to,'departments'))
    AND NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.voucher_id=p_voucher AND (
         NOT dalalek_stocktake.visibility(p_actor,t.item_id,'items')
      OR (t.department_id IS NOT NULL AND NOT dalalek_stocktake.visibility(p_actor,t.department_id,'departments'))
      OR (t.to_department_id IS NOT NULL AND NOT dalalek_stocktake.visibility(p_actor,t.to_department_id,'departments'))
    ));
END;
$function$;
-- Verify the active-admin path, keeping the original non-admin checks intact.
DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM public.app_users u CROSS JOIN public.vouchers v
    WHERE u.is_active AND u.role='admin'
      AND NOT dalalek_stocktake.voucher_visible(u.id,v.id,v.department_id,v.to_department_id))
  THEN RAISE EXCEPTION 'Admin read regression'; END IF;
END
$check$;
-- Deliberately not committed. Test actual API and both accounts in an isolated copy.
ROLLBACK;
