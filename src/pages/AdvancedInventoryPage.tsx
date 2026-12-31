import { Fragment, useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, FileSpreadsheet, Printer, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { openPrintDialog } from '@/lib/printSettings';
import { fetchItems, fetchWarehouses } from '@/lib/database';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import { exportCsv } from '@/lib/itemMovements';
import InventoryCountDablakPanel from '@/components/InventoryCountDablakPanel';

import {
  approveInventoryCount, cancelInventoryCount, closeInventoryCount, createInventoryCount, getInventoryCounts,
  saveInventoryCountLine, submitInventoryCount, validateCountQuantity,
} from '@/lib/inventoryCounts';
import type { CountScope, InventoryCount, InventoryCountLine } from '@/lib/inventoryCounts';
import type { Item, Warehouse } from '@/lib/supabase';

const statusName: Record<InventoryCount['status'], string> = {
  draft: 'مسودة', counting: 'قيد العد', submitted: 'قيد المراجعة', approved: 'معتمد', closed: 'مغلق', cancelled: 'ملغى',
};
const inputClass = 'rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-slate-100 px-3 py-2 text-sm w-full';
const fmt = (n: number) => n.toLocaleString('ar-IQ-u-nu-latn');

function errorMessage(err: unknown): string {
  const e = err as { code?: string; message?: string } | null;
  if (e?.code === '42P01' || e?.code === 'PGRST205' || e?.code === 'PGRST202') {
    return 'ميزة الجرد تحتاج تطبيق ترحيل قاعدة البيانات المرفق على بيئة اختبار أولاً.';
  }
  if (e?.code === '42501' || (e?.message ?? '').toLowerCase().includes('jwt')) {
    return e?.message ?? 'لا تملك صلاحية تنفيذ هذه العملية في الجرد.';
  }
  return e?.message ?? 'تعذّر تنفيذ عملية الجرد';
}

export default function AdvancedInventoryPage({ onOpenVoucher }: { onOpenVoucher: (id: string) => void }) {
  const { user, hasPermission } = useAuth();
  const { show } = useToast();
  const [counts, setCounts] = useState<InventoryCount[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [selectedCountId, setSelectedCountId] = useState('');
  const [countDataRevision, setCountDataRevision] = useState(0);
  const [warehouseId, setWarehouseId] = useState('');
  const [scope, setScope] = useState<CountScope>('full');
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [notes, setNotes] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [lineNotes, setLineNotes] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [action, setAction] = useState<'approve' | 'cancel' | 'close' | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');

  const canAdd = hasPermission('inventory_counts', 'add');
  const canEdit = hasPermission('inventory_counts', 'edit') || canAdd;
  const canApprove = user?.role === 'admin';
  const canCancel = hasPermission('inventory_counts', 'cancel');
  const canClose = canApprove;
  const selected = counts.find(c => c.id === selectedCountId) ?? null;
  const sortedLines = useMemo(() => [...(selected?.lines ?? [])].sort((a, b) => (a.item?.name ?? '').localeCompare(b.item?.name ?? '', 'ar')), [selected]);
  const counted = sortedLines.filter(l => l.counted_quantity !== null);
  const differences = sortedLines.filter(l => l.counted_quantity !== null && Number(l.expected_quantity) !== Number(l.counted_quantity));
  const pending = sortedLines.length - counted.length;
  const canCount = selected?.status === 'draft' || selected?.status === 'counting';
  const adjustment = selected?.adjustment?.[0];

  const load = async (preferred?: string) => {
    setLoading(true); setLoadError('');
    try {
      const [c, w, i] = await Promise.all([
        getInventoryCounts(),
        fetchWarehouses(),
        canAdd ? fetchItems() : Promise.resolve([]),
      ]);
      setCounts(c); setWarehouses(w); setItems(i);
      setCountDataRevision(n => n + 1);
      setSelectedCountId(prev => {
        const wanted = preferred || prev;
        return c.some(row => row.id === wanted) ? wanted : (c[0]?.id ?? '');
      });
      if (!warehouseId && w.length) setWarehouseId(w[0].id);
    } catch (err: unknown) {
      const msg = errorMessage(err); setLoadError(msg); show(msg, 'error');
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    setDrafts(Object.fromEntries((selected?.lines ?? []).map(l => [l.item_id, l.counted_quantity === null ? '' : String(l.counted_quantity)])));
    setLineNotes(Object.fromEntries((selected?.lines ?? []).map(l => [l.item_id, l.notes ?? ''])));
  }, [selectedCountId, countDataRevision]);

  const create = async () => {
    if (!canAdd || loading || loadError) return;
    if (!user || !warehouseId) { show('حدد مستودعاً', 'error'); return; }
    if (scope === 'partial' && selectedItems.length === 0) { show('اختر صنفاً واحداً على الأقل', 'error'); return; }
    setBusy(true);
    try {
      const id = await createInventoryCount(warehouseId, scope, selectedItems, notes);
      setNotes(''); setSelectedItems([]);
      await load(id);
      show('تم إنشاء جرد ولقطة الأرصدة بنجاح');
    } catch (err) { show(errorMessage(err), 'error'); }
    finally { setBusy(false); }
  };

  const saveLine = async (line: InventoryCountLine) => {
    if (!canEdit || !canCount || !selected) return;
    const parsed = validateCountQuantity(drafts[line.item_id] ?? '');
    if (parsed === null) { show('الكمية يجب أن تكون عدداً صحيحاً صفر أو أكبر، دون كسور', 'error'); return; }
    setBusy(true);
    try {
      await saveInventoryCountLine(selected.id, line.item_id, parsed, lineNotes[line.item_id] ?? '');
      setCounts(current => current.map(count => count.id === selected.id ? {
        ...count,
        status: count.status === 'draft' ? 'counting' : count.status,
        lines: count.lines.map(row => row.id === line.id
          ? { ...row, counted_quantity: parsed, notes: lineNotes[line.item_id]?.trim() || null }
          : row),
      } : count));
      show('تم حفظ العد');
    } catch (err) { show(errorMessage(err), 'error'); }
    finally { setBusy(false); }
  };

  const submit = async () => {
    if (!canEdit || !canCount || !selected || pending !== 0 || !window.confirm('هل تريد إرسال الجرد للمراجعة؟ لا يمكن تعديل العد بعد الإرسال.')) return;
    setBusy(true);
    try { await submitInventoryCount(selected.id); await load(selected.id); show('أُرسل الجرد للمراجعة'); }
    catch (err) { show(errorMessage(err), 'error'); }
    finally { setBusy(false); }
  };

  const confirmAction = async () => {
    if (!selected || !action || (action === 'cancel' ? !canCancel : !canApprove)) return;
    if (action === 'cancel' && reason.trim().length < 3) { show('أدخل سبب الإلغاء', 'error'); return; }
    if (action === 'approve' && differences.length > 0 && reason.trim().length < 3) { show('أدخل سبب اعتماد الفروقات', 'error'); return; }
    setBusy(true);
    try {
      if (action === 'approve') await approveInventoryCount(selected.id, reason.trim());
      else if (action === 'cancel') await cancelInventoryCount(selected.id, reason.trim());
      else await closeInventoryCount(selected.id);
      setAction(null); setReason(''); await load(selected.id);
      show(action === 'approve' ? 'تم اعتماد الجرد وترحيل الفروقات' : action === 'close' ? 'تم إغلاق الجرد' : 'تم إلغاء الجرد');
    } catch (err) { show(errorMessage(err), 'error'); }
    finally { setBusy(false); }
  };

  const download = () => {
    if (!selected || !hasPermission('inventory_counts','export')) return;
    exportCsv('الجرد_المتقدم.csv', ['المستودع','تاريخ الجرد','رمز الصنف','الصنف','الوحدة','الرصيد الدفتري','العد الفعلي','الفرق','ملاحظة'],
      sortedLines.map(l => [selected.warehouse?.name ?? '', selected.count_date, l.item?.code ?? '', l.item?.name ?? '', l.base_unit ?? l.item?.unit ?? '',
        Number(l.expected_quantity), l.counted_quantity === null ? '' : Number(l.counted_quantity),
        l.counted_quantity === null ? '' : Number(l.counted_quantity) - Number(l.expected_quantity), l.notes ?? '']));
  };

  return <div className="space-y-5" dir="rtl">
    <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
      <div><h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100 flex gap-2 items-center"><ClipboardCheck/>الجرد المتقدم</h1><p className="text-sm text-gray-500 dark:text-slate-400 mt-1">جرد شامل أو جزئي، لقطة رصيد، عد فعلي، فروقات، مراجعة واعتماد موثق</p></div>
      <div className="flex gap-2 flex-wrap">
        <button onClick={() => void load()} disabled={loading || busy} className="px-3 py-2 rounded-lg bg-white dark:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-600 flex items-center gap-2"><RefreshCw size={16}/>تحديث</button>
        <button onClick={download} disabled={!selected || !hasPermission('inventory_counts','export')} className="px-3 py-2 rounded-lg bg-white dark:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-600 flex items-center gap-2"><FileSpreadsheet size={16}/>Excel / CSV</button>
        <button onClick={() => openPrintDialog()} disabled={!selected || !hasPermission('inventory_counts','print')} className="px-3 py-2 rounded-lg bg-white dark:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-600 flex items-center gap-2"><Printer size={16}/>طباعة / حفظ PDF</button>
      </div>
    </div>
    <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-sm flex items-start gap-2">
      <ShieldCheck size={18} className="shrink-0 mt-0.5"/>
      <div role="status">عند الاعتماد تُراجع الأرصدة الحالية مقابل لقطة بدء الجرد، ثم تُرحّل الفروقات في سند تسوية واحد.</div>
    </div>
    {loadError && <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-4 text-red-800 dark:text-red-200">{loadError}</div>}

    {canAdd && <div className="rounded-xl bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-4 space-y-3 print:hidden">
      <h2 className="font-bold text-gray-800 dark:text-slate-100">إنشاء جلسة جرد جديدة</h2>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <label className="text-sm text-gray-700 dark:text-slate-200">المستودع
          <select className={`${inputClass} mt-1`} value={warehouseId} onChange={e=>setWarehouseId(e.target.value)}><option value="">اختر مستودعاً</option>{warehouses.map(w=><option value={w.id} key={w.id}>{w.name}</option>)}</select>
        </label>
        <fieldset className="min-w-0 text-sm text-gray-700 dark:text-slate-200">
          <legend>نوع الجرد</legend>
          <div className="mt-1 flex flex-wrap items-center gap-4 px-2 py-2">
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="inventory-count-scope" value="full" checked={scope === 'full'} onChange={() => setScope('full')} />
              الجرد الشامل
            </label>
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="inventory-count-scope" value="partial" checked={scope === 'partial'} onChange={() => setScope('partial')} />
              الجرد الجزئي
            </label>
          </div>
        </fieldset>
        <label className="text-sm text-gray-700 dark:text-slate-200">ملاحظات
          <input className={`${inputClass} mt-1`} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="اختياري"/>
        </label>
      </div>
      {scope === 'partial' && <div className="border border-gray-200 dark:border-slate-700 rounded-lg p-3 space-y-2">
        <label className="text-sm font-medium text-gray-700 dark:text-slate-300">اختر الأصناف ({selectedItems.length})</label>
        <div className="relative"><Search size={16} className="absolute right-2 top-2.5 text-gray-400 dark:text-slate-300"/><input className={`${inputClass} pr-8`} value={itemSearch} onChange={e=>setItemSearch(e.target.value)} placeholder="بحث عن صنف بالاسم أو الرمز"/></div>
        <div className="max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {items.filter(i=>[i.name,i.code].some(v=>v.toLowerCase().includes(itemSearch.toLowerCase()))).map(i=><label key={i.id} className="flex gap-2 items-center text-sm text-gray-700 dark:text-slate-200"><input type="checkbox" checked={selectedItems.includes(i.id)} onChange={e=>setSelectedItems(prev=>e.target.checked?[...prev,i.id]:prev.filter(id=>id!==i.id))}/>{i.name} — {i.code}</label>)}
        </div>
      </div>}
      <button onClick={() => void create()} disabled={!canAdd || loading || !!loadError || busy || !warehouseId || (scope === 'partial' && selectedItems.length === 0)} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold">إنشاء الجرد ولقطة الأرصدة</button>
    </div>}

    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 print:hidden">
      <div className="md:col-span-1 bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 overflow-hidden">
        <h2 className="font-bold p-4 border-b border-gray-200 dark:border-slate-700 text-gray-800 dark:text-slate-100">جلسات الجرد</h2>
        <div className="max-h-[380px] overflow-y-auto">
          {loading ? <p className="p-4 text-sm text-gray-500 dark:text-slate-300">تحميل...</p> : counts.length===0 ? <p className="p-4 text-sm text-gray-500 dark:text-slate-400">لا توجد جلسات جرد بعد</p> : counts.map(c=><button key={c.id} onClick={()=>setSelectedCountId(c.id)} className={`block w-full text-right p-3 border-b border-gray-100 dark:border-slate-700 ${selectedCountId===c.id?'bg-blue-50 dark:bg-slate-700':'hover:bg-gray-50 dark:hover:bg-slate-700/50'}`}>
            <b className="text-sm text-gray-800 dark:text-slate-100">{c.warehouse?.name ?? 'مستودع'} — {c.scope==='full'?'شامل':'جزئي'}</b>
            <p className="text-xs mt-1 text-gray-500 dark:text-slate-400">{c.count_date} · {statusName[c.status]}</p>
          </button>)}
        </div>
      </div>
      <div className="md:col-span-2 grid grid-cols-2 gap-3 content-start">
        <div className="rounded-xl p-4 bg-slate-100 dark:bg-slate-800"><p className="text-sm text-slate-600 dark:text-slate-300">المواد المشمولة</p><p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{fmt(sortedLines.length)}</p></div>
        <div className="rounded-xl p-4 bg-slate-100 dark:bg-slate-800"><p className="text-sm text-slate-600 dark:text-slate-300">المواد المعدودة</p><p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{fmt(counted.length)}</p></div>
        <div className="rounded-xl p-4 bg-amber-50 dark:bg-amber-950/30"><p className="text-sm text-amber-800 dark:text-amber-200">غير معدودة</p><p className="text-2xl font-bold text-amber-800 dark:text-amber-200">{fmt(pending)}</p></div>
        <div className="rounded-xl p-4 bg-blue-50 dark:bg-blue-950/30"><p className="text-sm text-blue-800 dark:text-blue-200">أسطر بها فرق</p><p className="text-2xl font-bold text-blue-800 dark:text-blue-200">{fmt(differences.length)}</p></div>
      </div>
    </div>

    {selected && <div className="rounded-xl bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 overflow-hidden">
      <div className="p-4 border-b border-gray-200 dark:border-slate-700 flex flex-wrap gap-3 items-center justify-between">
        <div><h2 className="font-bold text-gray-800 dark:text-slate-100">جرد {selected.warehouse?.name ?? ''} — {selected.count_date}</h2><p className="text-xs text-gray-500 dark:text-slate-400">{statusName[selected.status]} — {selected.scope==='full'?'شامل':'جزئي'}</p></div>
        <div className="flex flex-wrap gap-2 print:hidden">
          {canCount && canEdit && <button disabled={busy || pending>0} onClick={() => void submit()} className="px-3 py-2 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-40">إرسال للمراجعة</button>}
          {adjustment && <button className="px-3 py-2 text-sm text-blue-700 dark:text-blue-300" onClick={() => onOpenVoucher(adjustment.id)}>فتح سند التسوية {adjustment.voucher_number}</button>}
          {selected.status==='approved' && canClose && <button disabled={busy} onClick={() => { setReason(''); setAction('close'); }} className="px-3 py-2 rounded-lg bg-slate-700 text-white text-sm">إغلاق الجرد</button>}
          {selected.status==='submitted' && canApprove && <button disabled={busy} onClick={()=>{setReason('');setAction('approve');}} className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-sm">اعتماد الجرد</button>}
          {['draft','counting','submitted'].includes(selected.status) && canCancel && <button disabled={busy} onClick={()=>{setReason('');setAction('cancel');}} className="px-3 py-2 rounded-lg border border-red-300 text-red-600 dark:text-red-400 text-sm dark:border-red-800">إلغاء الجرد</button>}
        </div>
      </div>
      <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-sm">
        <thead className="bg-gray-50 dark:bg-slate-700 text-gray-700 dark:text-slate-200"><tr>{['الصنف','الوحدة','الرصيد الدفتري','العد الفعلي','الفرق','الملاحظات','الحفظ'].map(h=><th className="p-3 text-right" key={h}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-700">{sortedLines.map(l=>{
          const actual = l.counted_quantity === null ? null : Number(l.counted_quantity);
          const diff = actual === null ? null : actual-Number(l.expected_quantity);
          return <Fragment key={l.id}><tr className="text-gray-800 dark:text-slate-200">
            <td className="p-3 font-semibold">{l.item?.name ?? '—'} <p className="text-xs text-gray-500 dark:text-slate-400">{l.item?.code}</p></td>
            <td className="p-3">{l.base_unit ?? l.item?.unit}</td><td className="p-3 tabular-nums">{fmt(Number(l.expected_quantity))}</td>
            <td className="p-3"><input aria-label={`الكمية الفعلية ${l.item?.name}`} disabled={!canCount||!canEdit} type="number" inputMode="numeric" min={0} step={1} className={`${inputClass} max-w-28 print:hidden`} value={drafts[l.item_id]??''} onChange={e=>setDrafts(prev=>({...prev,[l.item_id]:e.target.value}))}/><span className="hidden print:inline">{actual===null?'—':fmt(actual)}</span></td>
            <td className={`p-3 tabular-nums font-bold ${diff===null?'text-gray-500':diff===0?'text-emerald-600 dark:text-emerald-300':'text-amber-700 dark:text-amber-300'}`}>{diff===null?'—':diff>0?`+${fmt(diff)}`:fmt(diff)}</td>
            <td className="p-3"><input aria-label={`ملاحظات ${l.item?.name}`} disabled={!canCount||!canEdit} className={`${inputClass} print:hidden`} value={lineNotes[l.item_id]??''} onChange={e=>setLineNotes(prev=>({...prev,[l.item_id]:e.target.value}))}/><span className="hidden print:inline">{l.notes??'—'}</span></td>
            <td className="p-3 print:hidden">{canCount && canEdit ? <button disabled={busy} onClick={() => void saveLine(l)} className="px-3 py-1.5 rounded-lg bg-slate-700 text-white text-xs disabled:opacity-40">حفظ العد</button>:'—'}</td>
          </tr><tr className="bg-slate-50/70 dark:bg-slate-900/40"><td colSpan={7} className="px-3 pb-3"><InventoryCountDablakPanel countId={selected.id} itemId={l.item_id} rows={l.dablak_lines ?? []} canEdit={canEdit} canCount={!!canCount} onRowsChange={rows=>setCounts(current=>current.map(count=>count.id===selected.id?{...count,lines:count.lines.map(line=>line.id===l.id?{...line,dablak_lines:rows}:line)}:count))}/></td></tr></Fragment>;
        })}</tbody>
      </table></div>
    </div>}
    {action && selected && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 print:hidden" onClick={()=>!busy&&setAction(null)}>
      <div className="w-full max-w-lg bg-white dark:bg-slate-800 rounded-xl p-5 space-y-4" onClick={e=>e.stopPropagation()}>
        <h3 className="font-bold text-gray-800 dark:text-slate-100">{action==='approve'?'اعتماد الجرد وترحيل الفروقات':action==='close'?'إغلاق الجرد':'إلغاء الجرد'}</h3>
        <p className="text-sm text-gray-600 dark:text-slate-300">{action==='approve'?'ستُفحص الأرصدة الحالية ثم ترحّل الفروقات المؤكدة في سند مرتبط بالجلسة.':'سيُغلق الجرد ولن يمكن تعديل العد بعد ذلك.'}</p>
        {action !== 'close' && <textarea value={reason} onChange={e=>setReason(e.target.value)} rows={3} className={inputClass} placeholder="سبب القرار (مطلوب عند وجود فروقات أو الإلغاء)"/>}
        <div className="flex gap-3"><button disabled={busy} onClick={() => void confirmAction()} className="px-4 py-2 rounded-lg bg-blue-600 text-white disabled:opacity-50">تأكيد</button><button disabled={busy} onClick={()=>setAction(null)} className="px-4 py-2 rounded-lg bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200">رجوع</button></div>
      </div>
    </div>}
  </div>;
}
