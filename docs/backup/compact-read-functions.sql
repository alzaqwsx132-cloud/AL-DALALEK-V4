-- Read-only RPCs. Preserve existing RLS and existing stock calculations.
CREATE OR REPLACE FUNCTION public.read_voucher_list_summary(p_types text[], p_offset integer DEFAULT 0, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $sql$
WITH headers AS MATERIALIZED (
 SELECT v.* FROM public.vouchers v WHERE v.voucher_type = ANY(p_types)
 ORDER BY v.created_at DESC,v.id OFFSET greatest(coalesce(p_offset,0),0) LIMIT least(greatest(coalesce(p_limit,200),1),200)
), groups AS (
 SELECT t.voucher_id,t.item_id,sum(t.quantity) quantity,min(t.line_no) first_line
 FROM public.transactions t JOIN headers h ON h.id=t.voucher_id GROUP BY t.voucher_id,t.item_id
), summaries AS (
 SELECT g.voucher_id,jsonb_agg(jsonb_build_object('item_id',g.item_id,'quantity',g.quantity,'items',
 CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object('name',i.name,'code',i.code,'unit',i.unit) END)
 ORDER BY g.first_line,g.item_id) materials FROM groups g LEFT JOIN public.items i ON i.id=g.item_id GROUP BY g.voucher_id
)
SELECT coalesce(jsonb_agg(to_jsonb(h) || jsonb_build_object(
 'warehouses',CASE WHEN w.id IS NULL THEN NULL ELSE jsonb_build_object('name',w.name,'code',w.code) END,
 'to_warehouses',CASE WHEN tw.id IS NULL THEN NULL ELSE jsonb_build_object('name',tw.name,'code',tw.code) END,
 'departments',CASE WHEN d.id IS NULL THEN NULL ELSE jsonb_build_object('name',d.name,'code',d.code) END,
 'to_departments',CASE WHEN td.id IS NULL THEN NULL ELSE jsonb_build_object('name',td.name,'code',td.code) END,
 'materials',coalesce(s.materials,'[]'::jsonb)) ORDER BY h.created_at DESC,h.id),'[]'::jsonb)
FROM headers h LEFT JOIN summaries s ON s.voucher_id=h.id
LEFT JOIN public.warehouses w ON w.id=h.warehouse_id LEFT JOIN public.warehouses tw ON tw.id=h.to_warehouse_id
LEFT JOIN public.departments d ON d.id=h.department_id LEFT JOIN public.departments td ON td.id=h.to_department_id;
$sql$;
REVOKE ALL ON FUNCTION public.read_voucher_list_summary(text[],integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_voucher_list_summary(text[],integer,integer) TO anon,authenticated;

CREATE OR REPLACE FUNCTION public.read_stock_levels_compact()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $sql$
WITH levels AS (
 SELECT coalesce(b.item_id,t.item_id) item_id,coalesce(b.warehouse_id,t.warehouse_id) warehouse_id,
 coalesce(b.balance,0) balance,t.min_quantity
 FROM public.app_warehouse_stock_balances b FULL JOIN public.stock_thresholds t USING(item_id,warehouse_id)
)
SELECT coalesce(jsonb_agg(jsonb_build_object('item_id',i.id,'item_name',i.name,'item_code',i.code,'item_unit',i.unit,
'warehouse_id',w.id,'warehouse_name',w.name,'warehouse_code',w.code,'balance',l.balance,'min_quantity',l.min_quantity)
ORDER BY i.id,w.id),'[]'::jsonb)
FROM levels l JOIN public.items i ON i.id=l.item_id JOIN public.warehouses w ON w.id=l.warehouse_id;
$sql$;
REVOKE ALL ON FUNCTION public.read_stock_levels_compact() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_stock_levels_compact() TO anon,authenticated;

CREATE OR REPLACE FUNCTION public.read_department_balances_compact()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $sql$
SELECT coalesce(jsonb_agg(jsonb_build_object('department_id',d.id,'department_name',d.name,'department_code',d.code,
'item_id',i.id,'item_name',i.name,'item_code',i.code,'item_unit',i.unit,'balance',b.balance)
ORDER BY d.id,i.id),'[]'::jsonb)
FROM public.app_department_stock_balances b JOIN public.departments d ON d.id=b.department_id JOIN public.items i ON i.id=b.item_id WHERE b.balance>0;
$sql$;
REVOKE ALL ON FUNCTION public.read_department_balances_compact() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_department_balances_compact() TO anon,authenticated;
