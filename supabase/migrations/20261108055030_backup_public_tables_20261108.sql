CREATE SCHEMA IF NOT EXISTS backup_20261108;

DO $$
DECLARE
  t record;
  src_count bigint;
  dst_count bigint;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('DROP TABLE IF EXISTS backup_20261108.%I', t.tablename);
    EXECUTE format('CREATE TABLE backup_20261108.%I AS TABLE public.%I', t.tablename, t.tablename);
    EXECUTE format('SELECT count(*) FROM public.%I', t.tablename) INTO src_count;
    EXECUTE format('SELECT count(*) FROM backup_20261108.%I', t.tablename) INTO dst_count;
    IF src_count <> dst_count THEN
      RAISE EXCEPTION 'backup mismatch for %: source %, copy %', t.tablename, src_count, dst_count;
    END IF;
  END LOOP;
END $$;
