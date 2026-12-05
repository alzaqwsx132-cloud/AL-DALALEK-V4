/*
# Dablak bulk movements — bulk resolution function

1. Purpose
- Adds `resolve_dablak_bulk_movement()`: given a movement type (issue, return,
  transfer_wh, transfer_dept), item, source and destination, and a list of
  bundle numbers, returns each bundle's recorded serial range — but only if
  every requested bundle exists as a single approved receipt and sits in the
  source with balance 1. Raises an Arabic error otherwise (nothing is returned).

2. Security
- SECURITY DEFINER with empty search_path; permission checks via
  user_can + dalalek_stocktake.visibility. Batch limited to 2..5000 bundles,
  duplicates (including Arabic-Indic duplicates) rejected.
- EXECUTE granted to anon, authenticated; revoked from PUBLIC.
*/
CREATE OR REPLACE FUNCTION public.resolve_dablak_bulk_movement(
  p_type text, p_item uuid, p_source uuid, p_destination uuid, p_numbers text[]
) RETURNS TABLE(dablak_number text, serial_from text, serial_to text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := COALESCE(dalalek_stocktake.record_actor(), public.current_app_user_id());
  source_kind text;
  resolved_count integer;
  requested_count integer := COALESCE(cardinality(p_numbers), 0);
BEGIN
  IF p_type IS NULL OR p_type NOT IN ('issue','return','transfer_wh','transfer_dept')
     OR p_item IS NULL OR p_source IS NULL OR p_destination IS NULL THEN
    RAISE EXCEPTION 'حدد نوع السند والمادة والمصدر والجهة المستلمة.';
  END IF;
  IF p_type IN ('transfer_wh','transfer_dept') AND p_source = p_destination THEN
    RAISE EXCEPTION 'اختر مصدرًا ووجهة مختلفين للتحويل.';
  END IF;
  IF actor IS NULL
     OR public.user_can(actor,'transactions','add',p_type) IS NOT TRUE
     OR dalalek_stocktake.visibility(actor,p_item,'items') IS NOT TRUE
     OR (p_type IN ('return','transfer_dept') AND dalalek_stocktake.visibility(actor,p_source,'departments') IS NOT TRUE)
     OR (p_type IN ('issue','transfer_dept') AND dalalek_stocktake.visibility(actor,p_destination,'departments') IS NOT TRUE) THEN
    RAISE EXCEPTION 'لا تملك صلاحية اختيار الدبالك لهذه الحركة.' USING ERRCODE='42501';
  END IF;
  IF requested_count NOT BETWEEN 2 AND 5000 THEN
    RAISE EXCEPTION 'دفعة الدبالك يجب أن تحتوي على 2 إلى 5000 دبلك.';
  END IF;
  IF EXISTS (SELECT FROM unnest(p_numbers) n(number) WHERE n.number IS NULL OR n.number !~ '^[0-9٠-٩۰-۹]{1,100}$') THEN
    RAISE EXCEPTION 'يوجد رقم دبلك غير صالح.';
  END IF;
  IF (SELECT count(DISTINCT inventory_internal.dablak_numeric(n.number)) FROM unnest(p_numbers) n(number)) <> requested_count THEN
    RAISE EXCEPTION 'تحتوي الدفعة على أرقام دبالك مكررة.';
  END IF;

  source_kind := CASE WHEN p_type IN ('return','transfer_dept') THEN 'department' ELSE 'warehouse' END;
  RETURN QUERY
  WITH requested AS (
    SELECT inventory_internal.dablak_numeric(n.number) AS bundle_key, n.ordinal
    FROM unnest(p_numbers) WITH ORDINALITY n(number, ordinal)
  ), receipts AS (
    SELECT r.bundle_key, min(r.bundle_number) AS number,
           min(r.serial_from) AS first_paper, min(r.serial_to) AS last_paper
    FROM inventory_internal.dablak_rows r JOIN requested q USING (bundle_key)
    WHERE r.item_id = p_item AND r.transaction_type = 'receipt' AND r.status = 'approved'
    GROUP BY r.bundle_key
    HAVING count(*) = 1
  )
  SELECT r.number, r.first_paper, r.last_paper
  FROM requested q
  JOIN receipts r USING (bundle_key)
  JOIN inventory_internal.dablak_positions pos USING (bundle_key)
  WHERE pos.item_id = p_item AND pos.kind = source_kind AND pos.location = p_source AND pos.balance = 1
  ORDER BY q.ordinal;

  GET DIAGNOSTICS resolved_count = ROW_COUNT;
  IF resolved_count <> requested_count THEN
    RAISE EXCEPTION 'بعض أرقام الدبالك غير متاحة في المصدر المحدد. راجع الأرقام والنطاقات.';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_dablak_bulk_movement(text,uuid,uuid,uuid,text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_dablak_bulk_movement(text,uuid,uuid,uuid,text[]) TO anon,authenticated;
NOTIFY pgrst,'reload schema';