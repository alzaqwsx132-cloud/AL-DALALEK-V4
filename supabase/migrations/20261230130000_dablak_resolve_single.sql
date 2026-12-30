-- Applied to the live database on 2026-12-30: allow resolving a single dablak number.
DO $fix$
DECLARE def text; fixed text;
BEGIN
  def:=pg_get_functiondef('public.resolve_dablak_bulk_movement(text,uuid,uuid,uuid,text[])'::regprocedure);
  fixed:=replace(def,'requested_count NOT BETWEEN 2 AND 5000','requested_count NOT BETWEEN 1 AND 5000');
  IF fixed=def THEN RAISE EXCEPTION 'limit not found'; END IF;
  EXECUTE fixed;
END $fix$;
