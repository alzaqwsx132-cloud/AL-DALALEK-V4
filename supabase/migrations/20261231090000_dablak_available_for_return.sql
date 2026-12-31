-- Applied to the live database on 2026-12-31. List numbered dablaks held by a department (return vouchers).
CREATE FUNCTION public.dablak_available_for_return(p_item uuid, p_department uuid, p_number text DEFAULT NULL)
RETURNS TABLE(dablak_number text, serial_from text, serial_to text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE actor uuid:=COALESCE(dalalek_stocktake.record_actor(),public.current_app_user_id()); bundle_filter numeric;
BEGIN
  IF actor IS NULL OR NOT dalalek_stocktake.visibility(actor,p_item,'items')
     OR (public.user_can(actor,'transactions','add','return') OR public.user_can(actor,'transactions','edit','return')) IS NOT TRUE THEN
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
  WHERE r.item_id=p_item AND p.location=p_department AND p.kind='department' AND p.balance=1
    AND r.transaction_type='receipt' AND r.status='approved'
    AND (bundle_filter IS NULL OR r.bundle_key=bundle_filter)
  ORDER BY r.bundle_key LIMIT 50;
END $$;
REVOKE ALL ON FUNCTION public.dablak_available_for_return(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dablak_available_for_return(uuid,uuid,text) TO anon,authenticated;
