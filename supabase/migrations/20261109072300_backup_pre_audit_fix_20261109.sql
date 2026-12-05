CREATE SCHEMA IF NOT EXISTS backup_pre_audit_20261109;

CREATE TABLE backup_pre_audit_20261109.vouchers AS SELECT * FROM public.vouchers;
CREATE TABLE backup_pre_audit_20261109.transactions AS SELECT * FROM public.transactions;
CREATE TABLE backup_pre_audit_20261109.audit_log AS SELECT * FROM public.audit_log;
CREATE TABLE backup_pre_audit_20261109.items AS SELECT * FROM public.items;
CREATE TABLE backup_pre_audit_20261109.warehouses AS SELECT * FROM public.warehouses;
CREATE TABLE backup_pre_audit_20261109.departments AS SELECT * FROM public.departments;
CREATE TABLE backup_pre_audit_20261109.app_users AS SELECT * FROM public.app_users;
CREATE TABLE backup_pre_audit_20261109.user_permissions AS SELECT * FROM public.user_permissions;
CREATE TABLE backup_pre_audit_20261109.transaction_type_permissions AS SELECT * FROM public.transaction_type_permissions;
CREATE TABLE backup_pre_audit_20261109.stock_thresholds AS SELECT * FROM public.stock_thresholds;
CREATE TABLE backup_pre_audit_20261109.voucher_type_colors AS SELECT * FROM public.voucher_type_colors;

CREATE TABLE backup_pre_audit_20261109.function_definitions AS
SELECT p.oid::regprocedure::text AS signature, pg_get_functiondef(p.oid) AS definition
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public';
