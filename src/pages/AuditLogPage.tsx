import { transactionTypes } from '@/lib/voucherTypes';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Search, ScrollText, Download, ChevronDown, ChevronUp } from 'lucide-react';
import VoucherEditComparison from '@/components/VoucherEditComparison';
import { isVoucherEditEntry, type AuditNameLookups } from '@/lib/voucherAudit';
import { auditDayKey, formatAuditTime } from '@/lib/auditTime';
import { fetchAuditLog, fetchItems, fetchWarehouses, fetchDepartments } from '@/lib/database';
import type { AuditLogEntry } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import PrintButton from '@/components/PrintButton';

const actionLabels: Record<string, string> = {
  create: 'إنشاء',
  update: 'تعديل',
  edit: 'تعديل سند',
  renumber: 'إعادة ترقيم',
  delete: 'حذف',
  activate: 'تفعيل',
  deactivate: 'تعطيل',
  reset_password: 'إعادة تعيين كلمة مرور',
  approve: 'اعتماد',
  cancel: 'إلغاء',
};

const moduleLabels: Record<string, string> = {
  items: 'الأصناف',
  warehouses: 'المستودعات',
  departments: 'الأقسام',
  transactions: 'السندات',
  transfers: 'التحويل المخزني',
  users: 'المستخدمون',
  audit_log: 'سجل التدقيق',
  balances: 'الجرد والأرصدة',
  inventory_counts: 'الجرد المتقدم',
};

const fieldClass = 'px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-500/30 text-sm bg-white dark:bg-slate-700 dark:text-slate-100';

function escapeCsvCell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function buildCsv(rows: AuditLogEntry[]) {
  const header = ['التاريخ والوقت (توقيت بغداد)', 'المستخدم', 'العملية', 'الوحدة', 'الوصف', 'المعرف', 'القيمة السابقة', 'القيمة الجديدة'];
  const lines = rows.map((e) => [
    formatAuditTime(e.created_at),
    e.user_name ?? '',
    actionLabels[e.action] ?? e.action,
    moduleLabels[e.module] ?? e.module,
    e.description ?? '',
    e.record_id ?? '',
    e.old_data ? JSON.stringify(e.old_data) : '',
    e.new_data ? JSON.stringify(e.new_data) : '',
  ].map(escapeCsvCell).join(','));
  return [header.map(escapeCsvCell).join(','), ...lines].join('\r\n');
}

export default function AuditLogPage({ onOpenVoucher }: { onOpenVoucher?: (id: string) => void }) {
  const { show } = useToast();
  const { user, hasPermission, hasTransactionTypePermission, permissions, transactionTypePermissions } = useAuth();
  const [lookups, setLookups] = useState<AuditNameLookups>({items: new Map(), warehouses: new Map(), departments: new Map()});
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [actionFilter, setActionFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        setLoading(true);
        const data = await fetchAuditLog(user?.id ?? '', 500);
        setEntries(data);
        const [items,warehouses,departments] = await Promise.all([
          hasPermission('items','view') ? fetchItems().catch(() => []) : [],
          hasPermission('warehouses','view') ? fetchWarehouses().catch(() => []) : [],
          hasPermission('departments','view') ? fetchDepartments().catch(() => []) : [],
        ]);
        setLookups({
          items: new Map(items.map(row => [row.id,row.name])),
          warehouses: new Map(warehouses.map(row => [row.id,row.name])),
          departments: new Map(departments.map(row => [row.id,row.name])),
        });
      } catch {
        show('فشل تحميل سجل التدقيق', 'error');
      } finally {
        setLoading(false);
      }
    })();
  }, [user?.id, permissions, transactionTypePermissions]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (user?.role !== 'admin' && e.module === 'transactions') {
        const type = e.new_data?.voucher_type ?? e.old_data?.voucher_type;
        if (!transactionTypes.some(v => v === type && hasTransactionTypePermission(v, 'view'))) return false;
      } else if (user?.role !== 'admin' && !permissions.some(p => p.module === e.module && p.can_view)) {
        return false;
      }
      if (moduleFilter !== 'all' && e.module !== moduleFilter) return false;
      if (actionFilter !== 'all' && e.action !== actionFilter) return false;
      if (dateFrom || dateTo) {
        const day = auditDayKey(e.created_at);
        if (!day || (dateFrom && day < dateFrom) || (dateTo && day > dateTo)) return false;
      }
      if (!term) return true;
      return (
        (e.user_name ?? '').toLowerCase().includes(term) ||
        (e.description ?? '').toLowerCase().includes(term) ||
        e.action.toLowerCase().includes(term)
      );
    });
  }, [entries, search, moduleFilter, actionFilter, dateFrom, dateTo, permissions, transactionTypePermissions, user?.role]);

  const modules = Array.from(new Set(entries.map((e) => e.module)));
  const actions = Array.from(new Set(entries.map((e) => e.action)));
  const hasFilters = search !== '' || moduleFilter !== 'all' || actionFilter !== 'all' || dateFrom !== '' || dateTo !== '';

  const resetFilters = () => {
    setSearch('');
    setModuleFilter('all');
    setActionFilter('all');
    setDateFrom('');
    setDateTo('');
  };

  const exportCsv = () => {
    if (!hasPermission('audit_log','export')) return;
    if (filtered.length === 0) {
      show('لا توجد سجلات للتصدير', 'error');
      return;
    }
    const blob = new Blob(['\uFEFF' + buildCsv(filtered)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `audit-log-${auditDayKey(new Date().toISOString())}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-4 print:hidden">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-slate-100">سجل التدقيق</h1>
          <p className="text-gray-500 dark:text-slate-400 text-sm mt-1">سجل جميع العمليات في النظام</p>
        </div>
        <div className="flex items-center gap-3">
          {hasPermission('audit_log','export') && <button
            onClick={exportCsv}
            className="flex items-center gap-2 px-4 py-2.5 bg-slate-700 dark:bg-slate-600 text-white rounded-lg hover:bg-slate-800 dark:hover:bg-slate-500 transition-colors font-medium text-sm shadow-sm"
          >
            <Download className="w-4 h-4" />
            تصدير Excel
          </button>}
          {hasPermission('audit_log','print') && <PrintButton />}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <select value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} className={fieldClass}>
          <option value="all">كل الوحدات</option>
          {modules.map((m) => (
            <option key={m} value={m}>{moduleLabels[m] ?? m}</option>
          ))}
        </select>
        <select value={actionFilter} onChange={(e) => setActionFilter(e.target.value)} className={fieldClass}>
          <option value="all">كل العمليات</option>
          {actions.map((a) => (
            <option key={a} value={a}>{actionLabels[a] ?? a}</option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400">
          من
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={fieldClass} />
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400">
          إلى
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={fieldClass} />
        </label>
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-slate-500" />
          <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="بحث..."
            className="w-full pr-10 pl-4 py-2 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-500/30 text-sm bg-white dark:bg-slate-700 dark:text-slate-100" />
        </div>
        {hasFilters && (
          <button onClick={resetFilters} className="text-sm text-slate-600 dark:text-slate-300 underline underline-offset-4 hover:text-slate-900 dark:hover:text-white">
            مسح الفلاتر
          </button>
        )}
      </div>

      <p className="text-xs text-gray-500 dark:text-slate-400 print:hidden">
        عدد السجلات المعروضة: {filtered.length} من آخر {entries.length} عملية
      </p>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 overflow-hidden overflow-x-auto">
        {loading ? (
          <div className="px-6 py-12 text-center text-gray-400 dark:text-slate-500">
            <ScrollText className="w-12 h-12 mx-auto mb-3 text-gray-200 dark:text-slate-600 animate-pulse" />
            <p className="text-sm">جاري التحميل...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-12 text-center text-gray-400 dark:text-slate-500">
            <ScrollText className="w-12 h-12 mx-auto mb-3 text-gray-200 dark:text-slate-600" />
            <p className="text-sm">لا توجد سجلات</p>
          </div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="bg-gray-50 dark:bg-slate-700/50 border-b border-gray-100 dark:border-slate-700">
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">#</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">المستخدم</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">العملية</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">الوحدة</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">الوصف</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase">التاريخ والوقت (بغداد)</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase print:hidden">التفاصيل</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-slate-700">
              {filtered.map((e, idx) => {
                const hasDetails = e.old_data !== null || e.new_data !== null;
                const expanded = expandedId === e.id;
                return (
                  <Fragment key={e.id}>
                    <tr className="table-row transition-colors">
                      <td className="px-4 py-3 text-sm text-gray-400 dark:text-slate-500">{idx + 1}</td>
                      <td className="px-4 py-3 text-sm font-medium text-gray-700 dark:text-slate-300">{e.user_name ?? '—'}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full ${
                          e.action === 'delete' ? 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300' :
                          e.action === 'create' ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300' :
                          e.action === 'update' ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300' :
                          e.action === 'deactivate' ? 'bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300' :
                          'bg-slate-50 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                        }`}>
                          {actionLabels[e.action] ?? e.action}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-600 dark:text-slate-400">{moduleLabels[e.module] ?? e.module}</td>
                      <td className="px-4 py-3 text-sm text-gray-600 dark:text-slate-400">{e.description ?? '—'}</td>
                      <td className="px-4 py-3 text-xs text-gray-600 dark:text-slate-300 whitespace-nowrap">
                        <time dir="ltr" dateTime={e.created_at}>{formatAuditTime(e.created_at)}</time>
                      </td>
                      <td className="px-4 py-3 print:hidden">
                        {hasDetails && (
                          <button
                            onClick={() => setExpandedId(expanded ? null : e.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                          >
                            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            {expanded ? 'إخفاء' : 'عرض'}
                          </button>
                        )}
                      </td>
                    </tr>
                    {expanded && hasDetails && (
                      <tr className="bg-gray-50 dark:bg-slate-900/40 print:hidden">
                        <td colSpan={7} className="px-4 py-4">
                          {onOpenVoucher && e.module === 'transactions' && e.record_id &&
                            <button className="mb-2 text-sm text-blue-700 dark:text-blue-300" onClick={() => onOpenVoucher(e.record_id!)}>فتح السند</button>}
                          {isVoucherEditEntry(e) ? <VoucherEditComparison entry={e} lookups={lookups} /> : <div className="grid gap-4 md:grid-cols-2">
                            <div>
                              <p className="text-xs font-semibold text-gray-500 dark:text-slate-400 mb-2">القيمة السابقة</p>
                              <pre dir="ltr" className="text-xs whitespace-pre-wrap break-all rounded-lg p-3 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 text-gray-700 dark:text-slate-200">
                                {e.old_data ? JSON.stringify(e.old_data, null, 2) : '—'}
                              </pre>
                            </div>
                            <div>
                              <p className="text-xs font-semibold text-gray-500 dark:text-slate-400 mb-2">القيمة الجديدة</p>
                              <pre dir="ltr" className="text-xs whitespace-pre-wrap break-all rounded-lg p-3 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 text-gray-700 dark:text-slate-200">
                                {e.new_data ? JSON.stringify(e.new_data, null, 2) : '—'}
                              </pre>
                            </div>
                          </div>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
