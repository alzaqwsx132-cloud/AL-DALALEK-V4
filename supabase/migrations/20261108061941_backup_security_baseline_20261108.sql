/*
# Security baseline backup (before authentication and access changes)

1. What this does
- Creates the schema backup_security_20261108 and copies every public table's rows into it.
- Copies the authentication user table (auth.users) for account recovery.
- Snapshots every public function definition, every policy, table row-level-security flags, and table grants.

2. Safety
- Read-only with respect to live data: only CREATE ... AS SELECT statements.
- IF NOT EXISTS guards make re-running safe. Live tables are not modified.

3. Notes
- Password hashes are copied into the backup schema as they already exist in the live database.
- Restoring is described in supabase/recovery/README.md.
*/

CREATE SCHEMA IF NOT EXISTS backup_security_20261108;

CREATE TABLE IF NOT EXISTS backup_security_20261108.app_users AS SELECT * FROM public.app_users;
CREATE TABLE IF NOT EXISTS backup_security_20261108.audit_log AS SELECT * FROM public.audit_log;
CREATE TABLE IF NOT EXISTS backup_security_20261108.departments AS SELECT * FROM public.departments;
CREATE TABLE IF NOT EXISTS backup_security_20261108.items AS SELECT * FROM public.items;
CREATE TABLE IF NOT EXISTS backup_security_20261108.stock_thresholds AS SELECT * FROM public.stock_thresholds;
CREATE TABLE IF NOT EXISTS backup_security_20261108.transaction_type_permissions AS SELECT * FROM public.transaction_type_permissions;
CREATE TABLE IF NOT EXISTS backup_security_20261108.transactions AS SELECT * FROM public.transactions;
CREATE TABLE IF NOT EXISTS backup_security_20261108.user_permissions AS SELECT * FROM public.user_permissions;
CREATE TABLE IF NOT EXISTS backup_security_20261108.voucher_type_colors AS SELECT * FROM public.voucher_type_colors;
CREATE TABLE IF NOT EXISTS backup_security_20261108.vouchers AS SELECT * FROM public.vouchers;
CREATE TABLE IF NOT EXISTS backup_security_20261108.warehouses AS SELECT * FROM public.warehouses;
CREATE TABLE IF NOT EXISTS backup_security_20261108.auth_users AS SELECT * FROM auth.users;

CREATE TABLE IF NOT EXISTS backup_security_20261108.function_definitions AS
SELECT p.oid::regprocedure::text AS signature, p.prosecdef AS security_definer, pg_get_functiondef(p.oid) AS definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public';

CREATE TABLE IF NOT EXISTS backup_security_20261108.policy_definitions AS
SELECT * FROM pg_policies;

CREATE TABLE IF NOT EXISTS backup_security_20261108.table_security AS
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relkind AS kind
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v');

CREATE TABLE IF NOT EXISTS backup_security_20261108.table_grants AS
SELECT * FROM information_schema.role_table_grants WHERE table_schema = 'public';
