DO $$
DECLARE
  d text;
BEGIN
  d := pg_get_functiondef('public.edit_voucher(uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb,text)'::regprocedure);
  IF position('تعديل السند المعتمد يتطلب صلاحية الاعتماد' IN d) = 0 THEN
    RAISE EXCEPTION 'edit_voucher message not found';
  END IF;
  d := replace(d, 'تعديل السند المعتمد يتطلب صلاحية الاعتماد', 'تعديل السند المعتمد يتطلب صلاحية تعديل السندات المعتمدة');
  EXECUTE d;
END $$;
