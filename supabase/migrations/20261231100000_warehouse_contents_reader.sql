-- Applied to the live database on 2026-12-31 (read-only function public.warehouse_contents).
CREATE OR REPLACE FUNCTION public.warehouse_contents(p_warehouse uuid)
RETURNS TABLE(item_id uuid, code text, name text, unit text, quantity numeric, numbers text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE actor uuid:=COALESCE(dalalek_stocktake.record_actor(),public.current_app_user_id());
BEGIN
  IF actor IS NULL OR public.user_can(actor,'balances','view') IS NOT TRUE THEN
    RAISE EXCEPTION 'لا تملك صلاحية عرض الأرصدة.' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
  SELECT i.id, i.code::text, i.name::text, i.unit::text, b.balance,
    COALESCE((SELECT array_agg(p.bundle_key::text ORDER BY p.bundle_key) FROM inventory_internal.dablak_positions p
      WHERE p.item_id=i.id AND p.kind='warehouse' AND p.location=p_warehouse AND p.balance=1), '{}')
  FROM public.warehouse_stock_balances b JOIN public.items i ON i.id=b.item_id
  WHERE b.warehouse_id=p_warehouse AND b.balance<>0 AND dalalek_stocktake.visibility(actor,i.id,'items')
  ORDER BY i.code;
END $$;
REVOKE ALL ON FUNCTION public.warehouse_contents(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.warehouse_contents(uuid) TO anon,authenticated;
