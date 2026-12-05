BEGIN;

ALTER TABLE public.user_permissions DROP CONSTRAINT user_permissions_module_check;
ALTER TABLE public.user_permissions ADD CONSTRAINT user_permissions_module_check
  CHECK (module IN ('dashboard','items','warehouses','departments','transactions','transfers',
                    'balances','inventory_counts','item_movements','reports','users','settings','audit_log'));

INSERT INTO public.user_permissions(user_id,module)
SELECT u.id, m.module FROM public.app_users u
CROSS JOIN (VALUES ('inventory_counts'), ('item_movements')) m(module)
WHERE u.role <> 'admin'
ON CONFLICT (user_id,module) DO NOTHING;

CREATE FUNCTION public.init_inventory_section_permissions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  INSERT INTO public.user_permissions(user_id,module)
  VALUES (NEW.id,'inventory_counts'),(NEW.id,'item_movements')
  ON CONFLICT (user_id,module) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.init_inventory_section_permissions() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER init_inventory_section_permissions
AFTER INSERT ON public.app_users FOR EACH ROW
WHEN (NEW.role IS DISTINCT FROM 'admin')
EXECUTE FUNCTION public.init_inventory_section_permissions();

ALTER POLICY inventory_counts_read ON public.inventory_counts
  USING ((SELECT public.inventory_permission('inventory_counts','view')));
ALTER POLICY inventory_count_lines_read ON public.inventory_count_lines
  USING ((SELECT public.inventory_permission('inventory_counts','view'))
    AND EXISTS (SELECT 1 FROM public.inventory_counts c WHERE c.id=count_id));

-- These screens need item and warehouse labels even if their navigation tabs
-- are disabled. Stock balances and general voucher visibility stay independent.
ALTER POLICY section_view ON public.items USING (
  (SELECT public.inventory_permission('items','view'))
  OR (SELECT public.inventory_permission('balances','view'))
  OR (SELECT public.inventory_permission('departments','view'))
  OR (SELECT public.inventory_permission('inventory_counts','view'))
  OR (SELECT public.inventory_permission('item_movements','view'))
  OR (SELECT public.can_view_voucher_reference()));
ALTER POLICY section_view ON public.warehouses USING (
  (SELECT public.inventory_permission('warehouses','view'))
  OR (SELECT public.inventory_permission('balances','view'))
  OR (SELECT public.inventory_permission('departments','view'))
  OR (SELECT public.inventory_permission('inventory_counts','view'))
  OR (SELECT public.inventory_permission('item_movements','view'))
  OR (SELECT public.can_view_voucher_reference()));
ALTER POLICY allowed_voucher ON public.vouchers USING (
  CASE WHEN inventory_count_id IS NULL THEN public.inventory_permission('transactions','view',voucher_type)
  ELSE (SELECT public.inventory_permission('inventory_counts','view'))
    OR (SELECT public.inventory_permission('item_movements','view')) END);

-- Update only the permission and audit module in the existing operations.
-- Retain their stock validation, locking, idempotency and effective grants.
DO $$
DECLARE
  spec record;
  definition text;
  updated text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.start_inventory_count(uuid,text,uuid[],text)', '''balances'',''add''', '''inventory_counts'',''add''', '', ''),
    ('public.save_inventory_count_line(uuid,uuid,numeric,text)', '''balances'',', '''inventory_counts'',', '', ''),
    ('public.submit_inventory_count(uuid)', '''balances'',', '''inventory_counts'',', '', ''),
    ('public.approve_inventory_count(uuid,text)', '''approve'',''balances''', '''approve'',''inventory_counts''', '', ''),
    ('public.close_inventory_count(uuid)', 'IF NOT public.inventory_permission(''balances'',''approve'') THEN', 'IF NOT public.inventory_permission(''users'',''view'') THEN',
      '''close'',''balances''', '''close'',''inventory_counts'''),
    ('public.cancel_inventory_count(uuid,text)', '''balances'',''approve''', '''inventory_counts'',''cancel''',
      '''cancel'',''balances''', '''cancel'',''inventory_counts'''),
    ('public.inventory_movement_users(uuid[])', '''balances'',''view''', '''item_movements'',''view''', '', ''),
    ('public.inventory_movement_edits(integer,integer)', '''balances'',''view''', '''item_movements'',''view''', '', '')
  ) AS specs(signature,old_check,new_check,old_audit,new_audit)
  LOOP
    definition := pg_get_functiondef(spec.signature::regprocedure);
    updated := replace(definition,spec.old_check,spec.new_check);
    IF updated=definition OR (spec.old_audit<>'' AND position(spec.old_audit in updated)=0) THEN
      RAISE EXCEPTION 'Unexpected definition for %',spec.signature;
    END IF;
    IF spec.old_audit<>'' THEN
      updated := replace(updated,spec.old_audit,spec.new_audit);
    END IF;
    EXECUTE updated;
  END LOOP;
END;
$$;

COMMIT;
