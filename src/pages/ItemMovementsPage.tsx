import { useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, Eye, FileSpreadsheet, Printer, RefreshCw, Search } from 'lucide-react';
import { openPrintDialog } from '@/lib/printSettings';
import { fetchDepartments, fetchItems, fetchWarehouses, describeDatabaseError } from '@/lib/database';
import { exportCsv, fetchItemMovements } from '@/lib/itemMovements';
import type { ItemMovement, MovementLocation } from '@/lib/itemMovements';
import { fetchStockLevels } from '@/lib/stock';
import { transactionTypes, voucherTypeConfig } from '@/lib/voucherTypes';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import type { Item, Warehouse, Department, StockLevel } from '@/lib/supabase';

type Props = { initialItemId?: string; onOpenVoucher: (id: string) => void };

const inputClass = 'h-11 w-full min-w-0 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-800 dark:text-slate-100 px-3 py-2 text-[15px] focus-visible:ring-2 focus-visible:ring-blue-500';
const number = (n: number) => n.toLocaleString('ar-IQ-u-nu-latn', { maximumFractionDigits: 3 });
const movementLabel = (row: ItemMovement) => row.event === 'adjustment' ? 'تسوية جرد'
  : row.event === 'edit' ? 'تعديل سند' : row.event === 'cancel' ? 'إلغاء سند' : voucherTypeConfig[row.transactionType]?.label ?? 'حركة سند';

export default function ItemMovementsPage({ initialItemId = '', onOpenVoucher }: Props) {
  const { show } = useToast();
  const { hasPermission, hasTransactionTypePermission } = useAuth();
  const canViewDepartments = hasPermission('departments','view');
  const canViewBalances = hasPermission('balances', 'view');
  const viewTypes = transactionTypes.filter(type => hasTransactionTypePermission(type,'view')).join(',');
  const [items, setItems] = useState<Item[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [levels, setLevels] = useState<StockLevel[]>([]);
  const [movements, setMovements] = useState<ItemMovement[]>([]);
  const [requestedLocationType, setLocationType] = useState<MovementLocation>('warehouse');
  const locationType = canViewDepartments ? requestedLocationType : 'warehouse';
  const [locationId, setLocationId] = useState('');
  const [itemId, setItemId] = useState(initialItemId);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => { if (initialItemId) setItemId(initialItemId); }, [initialItemId]);

  const load = async () => {
    setLoading(true);
    try {
      const [movementRows, itemRows, warehouseRows, deptRows, stockRows] = await Promise.all([
        fetchItemMovements(viewTypes ? viewTypes.split(',') as typeof transactionTypes : []), fetchItems(), fetchWarehouses(),
        canViewDepartments ? fetchDepartments() : [], canViewBalances ? fetchStockLevels() : [],
      ]);
      setMovements(movementRows);
      setItems(itemRows);
      setWarehouses(warehouseRows);
      setDepartments(deptRows);
      setLevels(stockRows);
      setLoaded(true);
    } catch (error: unknown) {
      show(error instanceof Error && error.message.startsWith('سجل حركة') ? error.message : describeDatabaseError(error), 'error');
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [viewTypes, canViewDepartments, canViewBalances]);

  const locations = locationType === 'warehouse' ? warehouses : departments;
  const filtered = useMemo(() => movements.filter((row) => {
    if (row.locationType !== locationType || (row.event !== 'adjustment' && !viewTypes.split(',').includes(row.transactionType))) return false;
    if (locationId && row.locationId !== locationId) return false;
    if (itemId && row.itemId !== itemId) return false;
    if (dateFrom && row.date < dateFrom) return false;
    if (dateTo && row.date > dateTo) return false;
    if (kind && (row.event ?? row.transactionType) !== kind) return false;
    const q = search.trim().toLowerCase();
    return !q || [row.itemName, row.itemCode, row.voucherNumber, row.locationName, row.counterparty, row.user ?? '', row.notes ?? ''].some((x) => x.toLowerCase().includes(q));
  }), [movements, locationType, locationId, itemId, dateFrom, dateTo, kind, search, viewTypes]);

  const totals = useMemo(() => ({
    inbound: filtered.reduce((s, r) => s + Math.max(r.change, 0), 0),
    outbound: filtered.reduce((s, r) => s - Math.min(r.change, 0), 0),
  }), [filtered]);
  const hasHistoricalFractions = filtered.some(r => !Number.isInteger(Math.abs(r.change)));
  const officialStocks = useMemo(() => new Map(levels.map(row => [
    `${row.item_id}|${row.warehouse_id}`, row.balance,
  ])), [levels]);
  const { running, mismatches } = useMemo(() => {
    const totalsByPosition = new Map<string, number>();
    const balances = new Map<string, { opening: number; closing: number; position: string }>();
    for (const row of movements) {
      if (row.locationType !== locationType) continue;
      const position = `${row.itemId}|${row.locationId}`;
      const opening = totalsByPosition.get(position) ?? 0;
      const closing = opening + row.change;
      totalsByPosition.set(position, closing);
      balances.set(row.id, { opening, closing, position });
    }
    const incomplete = new Set<string>();
    if (locationType === 'warehouse' && canViewBalances) {
      for (const [position, closing] of totalsByPosition) {
        if (Math.abs(closing - (officialStocks.get(position) ?? 0)) > 0.0000001) incomplete.add(position);
      }
    }
    if (!canViewBalances) balances.clear();
    for (const [id, balance] of balances) {
      if (incomplete.has(balance.position)) balances.delete(id);
    }
    return { running: balances, mismatches: incomplete };
  }, [movements, locationType, officialStocks, canViewBalances]);
  const currentBalance = canViewBalances && locationType === 'warehouse' && itemId && locationId
    ? officialStocks.get(`${itemId}|${locationId}`) ?? 0 : null;
  const visibleMismatches = filtered.some(row => mismatches.has(`${row.itemId}|${row.locationId}`));

  const handleExport = () => exportCsv('حركة_الأصناف.csv',
    ['التاريخ', 'السند', 'النوع', 'رمز الصنف', 'اسم الصنف', 'الموقع', 'الطرف الآخر', 'الوارد', 'الصادر', 'الرصيد الافتتاحي', 'الرصيد الختامي', 'الوحدة', 'المستخدم', 'ملاحظات'],
    filtered.map((r) => [r.date, r.voucherNumber, movementLabel(r), r.itemCode, r.itemName, r.locationName, r.counterparty,
      Math.max(r.change, 0), -Math.min(r.change, 0), running.get(r.id)?.opening ?? '', running.get(r.id)?.closing ?? '', r.unit, r.user ?? '', r.notes ?? '']));

  return <div className="movement-report min-w-0 space-y-5" dir="rtl">
    <div className="flex flex-wrap justify-between items-center gap-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 print:hidden">
      <div><h1 className="text-2xl sm:text-3xl font-extrabold leading-normal text-gray-900 dark:text-slate-100">حركة الأصناف</h1><p className="text-sm text-gray-500 dark:text-slate-400 mt-1">حركة السندات المعتمدة لكل مستودع أو قسم، دون جمع أرصدة المستودعات</p></div>
      <div className="flex flex-wrap gap-2">
        <button onClick={() => void load()} disabled={loading} className="px-3 py-2 rounded-lg border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 flex items-center gap-2"><RefreshCw size={16}/>{loading ? 'جارٍ التحديث' : 'تحديث'}</button>
        {hasPermission('item_movements','export') && <button onClick={handleExport} disabled={!loaded} className="px-3 py-2 rounded-lg border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 flex items-center gap-2"><FileSpreadsheet size={16}/>Excel / CSV</button>}
        {hasPermission('item_movements','print') && <button onClick={() => openPrintDialog()} className="px-3 py-2 rounded-lg border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 flex items-center gap-2"><Printer size={16}/>طباعة / حفظ PDF</button>}
      </div>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 bg-white dark:bg-slate-800 p-4 rounded-xl border border-gray-200 dark:border-slate-700 print:hidden">
      <label className="min-w-0 text-sm font-semibold text-gray-700 dark:text-slate-200">نوع الموقع
        <select className={`${inputClass} mt-1`} value={locationType} onChange={e => { setLocationType(e.target.value as MovementLocation); setLocationId(''); }}><option value="warehouse">مستودع</option>{canViewDepartments && <option value="department">قسم</option>}</select>
      </label>
      <label className="min-w-0 text-sm font-semibold text-gray-700 dark:text-slate-200">الموقع
        <select className={`${inputClass} mt-1`} value={locationId} onChange={e => setLocationId(e.target.value)}><option value="">جميع المواقع (حركات فقط)</option>{locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
      </label>
      <label className="min-w-0 text-sm font-semibold text-gray-700 dark:text-slate-200">الصنف
        <select className={`${inputClass} mt-1`} value={itemId} onChange={e => setItemId(e.target.value)}><option value="">جميع الأصناف</option>{items.map(i => <option key={i.id} value={i.id}>{i.code} — {i.name}</option>)}</select>
      </label>
      <label className="min-w-0 text-sm font-semibold text-gray-700 dark:text-slate-200">من تاريخ
        <input className={`${inputClass} mt-1`} type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}/>
      </label>
      <label className="min-w-0 text-sm font-semibold text-gray-700 dark:text-slate-200">إلى تاريخ
        <input className={`${inputClass} mt-1`} type="date" min={dateFrom || undefined} value={dateTo} onChange={e => setDateTo(e.target.value)}/>
      </label>
      <label className="min-w-0 text-sm font-semibold text-gray-700 dark:text-slate-200">نوع الحركة
        <select className={inputClass + ' mt-1'} value={kind} onChange={e => setKind(e.target.value)}>
          <option value="">جميع الحركات</option>
          {Object.entries(voucherTypeConfig).map(([value, config]) => <option key={value} value={value}>{config.label}</option>)}
          <option value="edit">تعديل سند</option><option value="cancel">إلغاء سند</option><option value="adjustment">تسوية جرد</option>
        </select>
      </label>
      <label className="min-w-0 text-sm font-semibold text-gray-700 dark:text-slate-200 sm:col-span-2">بحث
        <div className="relative mt-1"><Search className="absolute right-2 top-2.5 text-gray-400 dark:text-slate-300" size={16}/><input className={`${inputClass} pr-8`} value={search} onChange={e => setSearch(e.target.value)} placeholder="رقم السند أو اسم المادة"/></div>
      </label>
    </div>
    {hasHistoricalFractions && <p className="rounded-lg p-3 border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-sm">تنبيه: توجد كميات تاريخية كسرية؛ يعرض التقرير قيمها الأصلية دون تقريب أو تصحيح تلقائي. راجعها في سجل التدقيق قبل اتخاذ قرار مخزني.</p>}
    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
      <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 px-5 py-4"><p className="text-sm text-emerald-800 dark:text-emerald-200">إجمالي الوارد</p><p className="text-xl font-bold text-emerald-700 dark:text-emerald-300">{itemId ? number(totals.inbound) : 'اختر صنفاً'}</p></div>
      <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 px-5 py-4"><p className="text-sm text-rose-800 dark:text-rose-200">إجمالي الصادر</p><p className="text-xl font-bold text-rose-700 dark:text-rose-300">{itemId ? number(totals.outbound) : 'اختر صنفاً'}</p></div>
      {currentBalance !== null && <div className="rounded-xl bg-slate-100 dark:bg-slate-700 px-5 py-4"><p className="text-sm text-slate-600 dark:text-slate-300">الرصيد الحالي للمستودع المحدد</p><p className="text-xl font-bold text-slate-800 dark:text-slate-100">{number(currentBalance)}</p></div>}
    </div>
    <div className="rounded-xl overflow-hidden bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700">
      <div className="p-4 border-b border-gray-200 dark:border-slate-700 flex flex-wrap gap-3 justify-between items-center">
        <h2 className="font-bold text-gray-800 dark:text-slate-100">تفاصيل الحركة ({filtered.length})</h2>
        {visibleMismatches && <p className="text-xs text-amber-700 dark:text-amber-300">لا يمكن تأكيد أرصدة بعض الحركات من السجل المتاح. الرصيد الرسمي يظهر عند تحديد الصنف والمستودع.</p>}
      </div>
      <div className="overflow-x-auto" role="region" aria-label="جدول حركة الأصناف" tabIndex={0}><table className="w-full text-[15px] leading-relaxed min-w-[1180px]">
        <thead className="bg-gray-50 dark:bg-slate-700/60 text-gray-600 dark:text-slate-200"><tr>{['التاريخ','السند','نوع العملية','الصنف','الموقع','الطرف الآخر','وارد','صادر','الرصيد الافتتاحي','الرصيد الختامي','المستخدم','الملاحظات','الإجراء'].map(t => <th key={t} scope="col" className={`whitespace-nowrap px-3 py-3.5 text-right font-bold ${t === 'الإجراء' ? 'print:hidden' : ''}`}>{t}</th>)}</tr></thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-700 text-gray-800 dark:text-slate-200">
          {loading ? <tr><td className="text-center p-8" colSpan={13}>جاري تحميل الحركات...</td></tr> : filtered.length === 0 ? <tr><td className="text-center p-8" colSpan={13}>لا توجد حركات مطابقة</td></tr> : filtered.map(r => <tr key={r.id} className="even:bg-slate-50/70 dark:even:bg-slate-900/35 hover:bg-blue-50/70 dark:hover:bg-slate-700/60">
            <td className="p-3 whitespace-nowrap">{r.date}</td><td className="p-3 whitespace-nowrap tabular-nums text-right" dir="ltr">{r.voucherNumber}</td>
            <td className="p-3">{movementLabel(r)}</td>
            <td className="min-w-44 p-3"><strong className="font-bold">{r.itemName}</strong><p className="text-sm text-slate-600 dark:text-slate-300"><bdi>{r.itemCode}</bdi> · {r.unit}</p></td>
            <td className="p-3">{r.locationName}</td><td className="p-3">{r.counterparty}</td>
            <td className="p-3 whitespace-nowrap tabular-nums font-bold text-emerald-700 dark:text-emerald-300">{r.change > 0 ? number(r.change) : '—'}</td>
            <td className="p-3 whitespace-nowrap tabular-nums font-bold text-rose-700 dark:text-rose-300">{r.change < 0 ? number(-r.change) : '—'}</td>
            <td className="p-3 whitespace-nowrap tabular-nums font-bold">{running.has(r.id) ? number(running.get(r.id)!.opening) : '—'}</td>
            <td className="p-3 whitespace-nowrap tabular-nums font-bold">{running.has(r.id) ? number(running.get(r.id)!.closing) : '—'}</td>
            <td className="p-3">{r.user || '—'}</td><td className="p-3 max-w-[220px] whitespace-pre-wrap [overflow-wrap:anywhere]">{r.notes || '—'}</td>
            <td className="p-3 print:hidden">{(r.event === 'adjustment' ? hasPermission('item_movements','view') : hasTransactionTypePermission(r.transactionType,'view')) && <button title="فتح السند" onClick={() => onOpenVoucher(r.voucherId)} className="inline-flex whitespace-nowrap items-center gap-1.5 rounded-md px-2.5 py-1.5 font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-slate-600"><Eye size={16}/>فتح السند</button>}</td>
          </tr>)}</tbody>
      </table></div>
    </div>
    <p className="text-xs text-gray-500 dark:text-slate-400 print:hidden flex gap-2"><ArrowDownToLine size={14}/>الأرصدة قبل الحركة وبعدها محسوبة لكل صنف وموقع على حدة.</p>
    <div className="hidden print:block text-xs text-gray-600 mt-4 dark:text-slate-300">نظام الدبالك — تقرير حركة الأصناف — {new Date().toLocaleDateString('ar-IQ-u-nu-latn')}</div>
  </div>;
}
