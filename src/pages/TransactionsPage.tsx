import { useEffect, useRef, useState } from 'react';
import { Plus, Search, Printer, Eye, Pencil } from 'lucide-react';
import { openPrintDialog } from '@/lib/printSettings';
import { fetchItems, fetchWarehouses, fetchDepartments, describeDatabaseError } from '@/lib/database';
import { fetchVoucherById, fetchVoucherListSummaries, type VoucherListSummary, type VoucherMaterialSummary } from '@/lib/vouchers';
import { transactionTypes, voucherTypeConfig } from '@/lib/voucherTypes';
import type { Voucher, VoucherStatus, Item, Warehouse, Department } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import DablakHistoryPanel from '@/components/DablakHistoryPanel';
import { voucherLocations } from '@/lib/voucherLocations';
import VoucherFormModal from '@/components/VoucherFormModal';
import VoucherDetailModal from '@/components/VoucherDetailModal';
import { VoucherStatusBadge, VoucherTypeBadge } from '@/components/VoucherBadges';

const statusTabs: { key: 'all' | VoucherStatus; label: string }[] = [
  { key: 'all', label: 'الكل' },
  { key: 'draft', label: 'مسودات' },
  { key: 'approved', label: 'معتمدة' },
  { key: 'cancelled', label: 'ملغاة' },
];

const dateTime = new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' });
const formatQuantity = new Intl.NumberFormat('ar-IQ-u-nu-latn', { maximumFractionDigits: 10 });
const pageSize = 25;
const inputClass = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100';
const headClass = 'whitespace-nowrap px-3 py-3 text-right text-xs font-semibold text-slate-600 dark:text-slate-200';

function summarizeLines(lines: VoucherMaterialSummary[]) {
  const materials = new Map<string, string>();
  const byUnit = new Map<string, number>();
  for (const line of lines) {
    materials.set(line.item_id, line.items?.name ?? '—');
    const unit = line.items?.unit ?? '';
    byUnit.set(unit, (byUnit.get(unit) ?? 0) + Number(line.quantity));
  }
  const [first, second] = materials.values();
  const names = [first, second].filter(Boolean).join('، ') || '—';
  const quantities = [...byUnit].map(([unit, quantity]) => `${formatQuantity.format(quantity)} ${unit}`.trim());
  return { names, count: materials.size, quantities };
}

export default function TransactionsPage() {
  const { hasPermission, hasTransactionTypePermission } = useAuth();
  const { show } = useToast();
  const [vouchers, setVouchers] = useState<VoucherListSummary[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | VoucherStatus>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [selected, setSelected] = useState<Voucher | null>(null);
  const [editing, setEditing] = useState<Voucher | null>(null);
  const viewTypes = transactionTypes.filter(type => hasTransactionTypePermission(type, 'view')).join(',');
  const canAdd = transactionTypes.some(type => hasTransactionTypePermission(type, 'add'));

  const loadRequest = useRef(0);
  const load = async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setLoadError(false);
    try {
      const v = await fetchVoucherListSummaries(viewTypes ? viewTypes.split(',') as Voucher['voucher_type'][] : []);
      if (request === loadRequest.current) setVouchers(v);
    } catch (error: unknown) {
      if (request !== loadRequest.current) return;
      setLoadError(true);
      console.error('Could not load vouchers', error);
      show('تعذّر جلب السندات. أعد المحاولة.', 'error');
    } finally { if (request === loadRequest.current) setLoading(false); }
  };

  useEffect(() => {
    void load();
    return () => { loadRequest.current += 1; };
  }, [viewTypes]);

  const [addingLoading, setAddingLoading] = useState(false);
  const beginAdd = async () => {
    if (!canAdd || addingLoading) return;
    setAddingLoading(true);
    try {
      const [it, wh, dep] = await Promise.all([fetchItems(), fetchWarehouses(), fetchDepartments()]);
      setItems(it); setWarehouses(wh); setDepartments(dep);
      setFormOpen(true);
    } catch (error) { show(describeDatabaseError(error), 'error'); }
    finally { setAddingLoading(false); }
  };

  const canEdit = (voucher: Omit<Voucher, 'lines'>) => !voucher.inventory_count_id && voucher.status !== 'cancelled' &&
    hasTransactionTypePermission(voucher.voucher_type, 'edit') && hasPermission('transactions', 'edit') &&
    (voucher.status === 'draft' || hasPermission('transactions', 'edit_approved'));

  const [editingLoadingId, setEditingLoadingId] = useState<string | null>(null);
  const beginEdit = async (voucher: Omit<Voucher, 'lines'>) => {
    if (editingLoadingId || !canEdit(voucher)) return;
    setEditingLoadingId(voucher.id);
    try {
      const [current, it, wh, dep] = await Promise.all([
        fetchVoucherById(voucher.id), fetchItems(), fetchWarehouses(), fetchDepartments(),
      ]);
      if (!canEdit(current)) { show('لا يمكن تعديل هذا السند حسب حالته وصلاحياتك.', 'error'); return; }
      setItems(it); setWarehouses(wh); setDepartments(dep);
      setEditing(current); setSelected(null);
    } catch (error) { show(describeDatabaseError(error), 'error'); }
    finally { setEditingLoadingId(null); }
  };

  const openVoucher = async (id: string) => {
    try {
      setSelected(await fetchVoucherById(id));
    } catch (error) { show(describeDatabaseError(error), 'error'); }
  };

  const onVoucherChanged = () => {
    setFormOpen(false);
    setEditing(null);
    setSelected(null);
    setHistoryRevision(revision => revision + 1);
    void load();
  };

  const query = search.trim().toLowerCase();
  const invalidRange = Boolean(fromDate && toDate && fromDate > toDate);
  const filtered = vouchers.filter((v) => {
    if (v.inventory_count_id ? !hasPermission('balances','view') : !hasTransactionTypePermission(v.voucher_type, 'view')) return false;
    if (typeFilter !== 'all' && v.voucher_type !== typeFilter) return false;
    if (statusFilter !== 'all' && v.status !== statusFilter) return false;
    if (invalidRange || (fromDate && v.voucher_date < fromDate) || (toDate && v.voucher_date > toDate)) return false;
    if (!query) return true;
    const route = voucherLocations(v.voucher_type, v);
    const fields = [v.voucher_number, v.notes, route.from, route.to, ...v.materials.flatMap(line => [line.items?.name, line.items?.code])];
    return fields.some(field => field?.toLowerCase().includes(query));
  });

  const canPrint = (voucher: Omit<Voucher, 'lines'>) => voucher.inventory_count_id
    ? hasPermission('balances', 'print')
    : hasTransactionTypePermission(voucher.voucher_type, 'print');
  const printable = filtered.filter(canPrint);
  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(currentPage, lastPage);
  const pageStart = (page - 1) * pageSize;
  const counts: Record<VoucherStatus, number> = { approved: 0, draft: 0, cancelled: 0 };
  for (const voucher of filtered) counts[voucher.status] += 1;
  const typeTabs = [
    { key: 'all', label: 'الكل' },
    ...transactionTypes.filter((type) => hasTransactionTypePermission(type, 'view')).map((type) => ({ key: type, label: voucherTypeConfig[type].label })),
  ];
  const hasFilters = Boolean(search || fromDate || toDate || statusFilter !== 'all' || typeFilter !== 'all');
  const resetFilters = () => {
    setSearch('');
    setFromDate('');
    setToDate('');
    setTypeFilter('all');
    setStatusFilter('all');
    setCurrentPage(1);
  };

  return <div dir="rtl" className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
      <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">السندات</h1>
      <div className="flex items-center gap-2">
        {printable.length > 0 && !loading && !loadError && <button type="button" onClick={() => openPrintDialog()} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100"><Printer className="h-4 w-4" />طباعة القائمة</button>}
        {canAdd && <button type="button" onClick={() => void beginAdd()} disabled={addingLoading} className="disabled:opacity-60 flex items-center gap-2 rounded-lg bg-slate-700 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-blue-700 dark:hover:bg-blue-800"><Plus className="h-4 w-4" />{addingLoading ? 'جاري فتح النموذج…' : 'إضافة سند'}</button>}
      </div>
    </div>

    {viewTypes && <DablakHistoryPanel key={viewTypes} viewTypes={viewTypes} revision={historyRevision} onOpen={openVoucher} />}

    <section aria-labelledby="voucher-list-title" className="space-y-3">
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-600 dark:bg-slate-800 print:hidden">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="voucher-list-title" className="font-bold text-slate-900 dark:text-slate-100">قائمة السندات</h2>
          {hasFilters && <button type="button" onClick={resetFilters} className="text-sm text-blue-700 hover:underline dark:text-blue-300">مسح التصفية</button>}
        </div>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
          <label className="col-span-2 text-sm text-slate-700 dark:text-slate-200 lg:col-span-1">بحث في القائمة
            <span className="relative mt-1 block">
              <Search className="absolute right-3 top-3 h-4 w-4 text-slate-500 dark:text-slate-300" />
              <input value={search} onChange={e => { setSearch(e.target.value); setCurrentPage(1); }} placeholder="رقم السند، الصنف، الموقع" className={`${inputClass} pr-10`} />
            </span>
          </label>
          <label className="text-sm text-slate-700 dark:text-slate-200">النوع
            <select value={typeFilter} onChange={e => { setTypeFilter(e.target.value); setCurrentPage(1); }} className={`${inputClass} mt-1`}>
              {typeTabs.map(tab => <option key={tab.key} value={tab.key}>{tab.label}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-700 dark:text-slate-200">الحالة
            <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value as 'all' | VoucherStatus); setCurrentPage(1); }} className={`${inputClass} mt-1`}>
              {statusTabs.map(tab => <option key={tab.key} value={tab.key}>{tab.label}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-700 dark:text-slate-200">من تاريخ
            <input type="date" dir="ltr" value={fromDate} onChange={e => { setFromDate(e.target.value); setCurrentPage(1); }} className={`${inputClass} mt-1`} />
          </label>
          <label className="text-sm text-slate-700 dark:text-slate-200">إلى تاريخ
            <input type="date" dir="ltr" min={fromDate || undefined} value={toDate} onChange={e => { setToDate(e.target.value); setCurrentPage(1); }} className={`${inputClass} mt-1`} />
          </label>
        </div>
        {invalidRange && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">تاريخ النهاية يجب أن يساوي تاريخ البداية أو يأتي بعده.</p>}
        {!loading && !loadError && !invalidRange && <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([['السندات المطابقة', filtered.length], ['معتمدة', counts.approved], ['مسودات', counts.draft], ['ملغاة', counts.cancelled]] as const).map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm dark:bg-slate-700/70">
              <dt className="text-slate-600 dark:text-slate-200">{label}</dt><dd className="font-semibold text-slate-900 dark:text-white">{formatQuantity.format(value)}</dd>
            </div>
          ))}
        </dl>}
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-600 dark:bg-slate-800">
        <table className="w-full min-w-[900px] text-slate-900 dark:text-slate-100">
          <thead className="bg-slate-50 dark:bg-slate-700">
            <tr>
              {['رقم السند والتاريخ', 'النوع والحالة', 'المواد', 'الكميات', 'المصدر', 'الوجهة', 'الاعتماد'].map(label => <th key={label} scope="col" className={headClass}>{label}</th>)}
              <th scope="col" className={`${headClass} print:hidden`}>إجراء</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {loading || loadError || filtered.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-sm text-slate-600 dark:text-slate-300">
                {loading ? 'جاري التحميل…' : loadError
                  ? <span role="alert">تعذّر جلب السندات. <button type="button" onClick={() => void load()} className="text-blue-700 underline dark:text-blue-300">إعادة المحاولة</button></span>
                  : invalidRange ? 'صحّح نطاق التاريخ لعرض السندات.' : 'لا توجد سندات مطابقة.'}
              </td></tr>
            ) : filtered.map((v, index) => {
              const { from, to } = voucherLocations(v.voucher_type, v);
              const summary = summarizeLines(v.materials);
              const shownOnPage = index >= pageStart && index < pageStart + pageSize;
              return <tr key={v.id} className={`text-sm hover:bg-slate-50 dark:hover:bg-slate-700/40 ${shownOnPage ? '' : 'page-offscreen-row'} ${canPrint(v) ? 'print:table-row' : 'print:hidden'}`}>
                <td className="px-3 py-2.5 whitespace-nowrap"><bdi dir="ltr" className="block font-mono font-semibold">{v.voucher_number}</bdi>
                  <bdi dir="ltr" className="block text-xs text-slate-500 dark:text-slate-300">{v.voucher_date}</bdi>
                </td>
                <td className="px-3 py-2.5"><div className="flex flex-wrap gap-1.5">{v.inventory_count_id ? 'تسوية جرد' : <VoucherTypeBadge type={v.voucher_type} />}<VoucherStatusBadge status={v.status} /></div></td>
                <td className="max-w-56 px-3 py-2.5">
                  <span className="block truncate" title={summary.names}>{summary.names}</span>
                  {summary.count > 0 && <span className="block text-xs text-slate-500 dark:text-slate-300">عدد الأصناف {summary.count}</span>}
                </td>
                <td className="max-w-52 px-3 py-2.5" title={summary.quantities.join('، ')}>
                  <span className="block truncate">{summary.quantities.join('، ') || '—'}</span>
                </td>
                <td className="px-3 py-2.5">{from ?? '—'}</td>
                <td className="px-3 py-2.5">{to ?? '—'}</td>
                <td className="px-3 py-2.5 text-xs">{v.approved_at ? dateTime.format(new Date(v.approved_at)) : '—'}</td>
                <td className="px-3 py-2.5 print:hidden"><div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void openVoucher(v.id)} className="flex items-center gap-1 whitespace-nowrap text-xs font-medium text-blue-700 hover:underline dark:text-blue-300" aria-label={`عرض السند ${v.voucher_number}`}>
                    <Eye className="h-4 w-4" />عرض
                  </button>
                  {canEdit(v) && <button type="button" disabled={editingLoadingId !== null} onClick={() => void beginEdit(v)}
                    className="flex items-center gap-1 whitespace-nowrap text-xs font-medium text-blue-700 hover:underline disabled:opacity-50 dark:text-blue-300"
                    aria-label={`تعديل السند ${v.voucher_number}`}>
                    <Pencil className="h-4 w-4" />{editingLoadingId === v.id ? 'جاري الفتح…' : 'تعديل'}
                  </button>}
                </div></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      {!loading && !loadError && lastPage > 1 && <nav aria-label="صفحات قائمة السندات" className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-700 dark:text-slate-200 print:hidden">
        <span>عرض {pageStart + 1} إلى {Math.min(pageStart + pageSize, filtered.length)} من {filtered.length} سند</span>
        <div className="flex items-center gap-2">
          <button type="button" className="rounded border border-slate-300 px-3 py-1.5 disabled:opacity-50 dark:border-slate-500" disabled={page === 1} onClick={() => setCurrentPage(page - 1)}>السابق</button>
          <button type="button" className="rounded border border-slate-300 px-3 py-1.5 disabled:opacity-50 dark:border-slate-500" disabled={page === lastPage} onClick={() => setCurrentPage(page + 1)}>التالي</button>
        </div>
      </nav>}
    </section>
    {((formOpen && canAdd) || (editing && hasTransactionTypePermission(editing.voucher_type, 'edit'))) && (
      <VoucherFormModal
        items={items}
        warehouses={warehouses}
        departments={departments}
        voucher={editing}
        onClose={() => { setFormOpen(false); setEditing(null); }}
        onSaved={onVoucherChanged}
      />
    )}
    {selected && (selected.inventory_count_id ? hasPermission('balances', 'view') : hasTransactionTypePermission(selected.voucher_type, 'view')) && (
      <VoucherDetailModal
        voucher={selected}
        onClose={() => setSelected(null)}
        onEdit={() => void beginEdit(selected)}
        onChanged={onVoucherChanged}
      />
    )}
  </div>;
}
