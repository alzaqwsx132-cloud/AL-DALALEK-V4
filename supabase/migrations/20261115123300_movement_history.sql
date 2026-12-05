BEGIN;
CREATE FUNCTION public.inventory_movement_users(p_voucher_ids uuid[])
RETURNS TABLE(id uuid, approved_name text, cancelled_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.inventory_permission('balances','view') THEN
    RAISE EXCEPTION 'لا تملك صلاحية عرض حركة الأصناف' USING ERRCODE='42501';
  END IF;
  RETURN QUERY SELECT v.id,COALESCE(a.full_name,c.full_name),x.full_name
  FROM public.vouchers v
  LEFT JOIN public.app_users a ON a.id=v.approved_by
  LEFT JOIN public.app_users c ON c.id=v.created_by
  LEFT JOIN public.app_users x ON x.id=v.cancelled_by
  WHERE v.id=ANY(p_voucher_ids)
    AND (public.inventory_permission('transactions','view',v.voucher_type)
      OR v.inventory_count_id IS NOT NULL);
END;
$$;

CREATE FUNCTION public.inventory_movement_edits(p_limit integer DEFAULT 500,p_offset integer DEFAULT 0)
RETURNS SETOF public.audit_log
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF NOT public.inventory_permission('balances','view') THEN
    RAISE EXCEPTION 'لا تملك صلاحية عرض حركة الأصناف' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
  SELECT a.* FROM public.audit_log a
  JOIN public.vouchers v ON v.id::text=a.record_id
  WHERE a.module='transactions' AND a.action='edit'
    AND public.inventory_permission('transactions','view',v.voucher_type)
    AND (a.old_data->>'status'='approved' OR a.new_data->>'status'='approved'
      OR v.approved_at<=a.created_at)
    AND jsonb_typeof(a.old_data->'lines')='array' AND jsonb_typeof(a.new_data->'lines')='array'
  ORDER BY a.created_at DESC,a.id
  LIMIT least(greatest(p_limit,1),500) OFFSET greatest(p_offset,0);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.inventory_movement_users(uuid[]),public.inventory_movement_edits(integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.inventory_movement_users(uuid[]),public.inventory_movement_edits(integer,integer) TO authenticated;
COMMIT;
