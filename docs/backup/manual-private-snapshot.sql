-- Manual fallback: private, consistent in-database DATA snapshot only.
-- Run only as the authorized database owner in the verified Bolt database.
-- NOT a migration. NOT a full or independent disaster recovery backup.
-- Does not change application rows, settings, or existing backup tables.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';
DO $backup$
DECLARE
  dest text := 'backup_manual_' || to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS_US');
  t record;
  target_name text;
  n_source bigint;
  n_copy bigint;
  mismatch boolean;
BEGIN
  EXECUTE format('CREATE SCHEMA %I', dest);
  EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC, anon, authenticated', dest);
  EXECUTE format('CREATE TABLE %I.manifest (source_schema text NOT NULL, source_table text NOT NULL, copy_table text NOT NULL, row_count bigint NOT NULL, checked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (source_schema,source_table))', dest);
  FOR t IN
    SELECT schemaname, tablename
    FROM pg_catalog.pg_tables
    WHERE schemaname IN ('public','inventory_internal')
      AND tablename !~* 'backup'
    ORDER BY schemaname, tablename
  LOOP
    target_name := t.schemaname || '__' || t.tablename;
    IF length(target_name) > 63 THEN
      RAISE EXCEPTION 'Backup table name too long: %', target_name;
    END IF;
    EXECUTE format('CREATE TABLE %I.%I AS SELECT * FROM %I.%I', dest,target_name,t.schemaname,t.tablename);
    EXECUTE format('SELECT count(*) FROM %I.%I',t.schemaname,t.tablename) INTO n_source;
    EXECUTE format('SELECT count(*) FROM %I.%I',dest,target_name) INTO n_copy;
    EXECUTE format(
      'SELECT EXISTS (SELECT to_jsonb(s) FROM %I.%I s EXCEPT ALL SELECT to_jsonb(b) FROM %I.%I b) OR EXISTS (SELECT to_jsonb(b) FROM %I.%I b EXCEPT ALL SELECT to_jsonb(s) FROM %I.%I s)',
      t.schemaname,t.tablename,dest,target_name,dest,target_name,t.schemaname,t.tablename
    ) INTO mismatch;
    IF n_source <> n_copy OR mismatch THEN
      RAISE EXCEPTION 'Backup mismatch for %.%',t.schemaname,t.tablename;
    END IF;
    EXECUTE format('INSERT INTO %I.manifest(source_schema,source_table,copy_table,row_count) VALUES ($1,$2,$3,$4)',dest)
      USING t.schemaname,t.tablename,target_name,n_copy;
    RAISE NOTICE 'Verified %.%: % rows',t.schemaname,t.tablename,n_copy;
  END LOOP;
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM PUBLIC, anon, authenticated',dest);
  RAISE NOTICE 'Private snapshot: %; same database only, independent backup still required',dest;
END
$backup$;
COMMIT;
