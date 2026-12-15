import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useToast } from '@/components/Toast';
import { deleteInventoryCountDablak, saveInventoryCountDablak, type InventoryCountDablakLine } from '@/lib/inventoryCounts';
import { emptyDablak, validateDablak, type DablakFields } from '@/lib/dablak';

const field = 'w-full rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-slate-100 px-3 py-2 text-sm';
const button = 'inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-600 disabled:opacity-40';

export default function InventoryCountDablakPanel({ countId, itemId, rows, canEdit, canCount, onRowsChange }: {
  countId: string;
  itemId: string;
  rows: InventoryCountDablakLine[];
  canEdit: boolean;
  canCount: boolean;
  onRowsChange: (rows: InventoryCountDablakLine[]) => void;
}) {
  const { show } = useToast();
  const [draft, setDraft] = useState<DablakFields>({ ...emptyDablak });
  const [busy, setBusy] = useState(false);

  const add = async () => {
    if (!canEdit || !canCount || busy) return;
    const error = validateDablak(draft, 1);
    if (error) { show(error, 'error'); return; }
    setBusy(true);
    try {
      const id = await saveInventoryCountDablak(countId, itemId, draft.dablakNumber.trim(), draft.serialFrom.trim(), draft.serialTo.trim());
      onRowsChange([...rows, { id, dablak_number: draft.dablakNumber.trim(), serial_from: draft.serialFrom.trim(), serial_to: draft.serialTo.trim() }]);
      setDraft({ ...emptyDablak });
      show('تم تسجيل الدبلك ضمن الجرد فقط، دون تغيير رصيد المستودع');
    } catch (error) {
      show(error instanceof Error ? error.message : 'تعذر حفظ رقم الدبلك', 'error');
    } finally { setBusy(false); }
  };

  const remove = async (row: InventoryCountDablakLine) => {
    if (!canEdit || !canCount || busy || !window.confirm('حذف تسجيل هذا الدبلك من الجرد؟ لن يتغير رصيد المستودع.')) return;
    setBusy(true);
    try {
      await deleteInventoryCountDablak(row.id);
      onRowsChange(rows.filter(entry => entry.id !== row.id));
      show('تم حذف تسجيل الدبلك من الجرد');
    } catch (error) {
      show(error instanceof Error ? error.message : 'تعذر حذف التسجيل', 'error');
    } finally { setBusy(false); }
  };

  return <div className="space-y-3 rounded-lg border border-indigo-200 dark:border-slate-600 bg-indigo-50/50 dark:bg-slate-900/50 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h4 className="font-bold text-sm text-slate-800 dark:text-slate-100">أرقام الدبالك الموجودة فعلياً في المستودع</h4>
        <p className="text-xs text-slate-600 dark:text-slate-300">سجّل المتبقي غير المصروف فقط. هذا سجل جرد مستقل ولا ينشئ سند إدخال ولا يغيّر الكمية.</p>
      </div>
      <span className="rounded-full bg-white dark:bg-slate-700 px-3 py-1 text-xs font-bold">{rows.length.toLocaleString('ar-IQ')} دبلك مسجل</span>
    </div>
    {rows.length > 0 && <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-xs">
        <thead><tr className="text-right text-slate-600 dark:text-slate-300">{['رقم الدبلك','التسلسل من','التسلسل إلى',''].map(label=><th key={label} className="p-2">{label}</th>)}</tr></thead>
        <tbody>{rows.map(row=><tr key={row.id} className="border-t border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100">
          <td className="p-2"><bdi dir="ltr">{row.dablak_number}</bdi></td>
          <td className="p-2"><bdi dir="ltr">{row.serial_from}</bdi></td>
          <td className="p-2"><bdi dir="ltr">{row.serial_to}</bdi></td>
          <td className="p-2 text-left print:hidden">{canEdit && canCount && <button type="button" disabled={busy} onClick={()=>void remove(row)} className="rounded p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30" aria-label={`حذف الدبلك ${row.dablak_number}`}><Trash2 size={15}/></button>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {canEdit && canCount && <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end print:hidden">
      <label className="text-xs font-medium text-slate-700 dark:text-slate-200">رقم الدبلك
        <input className={field} inputMode="numeric" dir="ltr" value={draft.dablakNumber} disabled={busy} onChange={e=>setDraft(current=>({...current,dablakNumber:e.target.value}))} placeholder="مثال: 1"/>
      </label>
      <label className="text-xs font-medium text-slate-700 dark:text-slate-200">التسلسل من
        <input className={field} inputMode="numeric" dir="ltr" value={draft.serialFrom} disabled={busy} onChange={e=>setDraft(current=>({...current,serialFrom:e.target.value}))} placeholder="مثال: 1"/>
      </label>
      <label className="text-xs font-medium text-slate-700 dark:text-slate-200">التسلسل إلى
        <input className={field} inputMode="numeric" dir="ltr" value={draft.serialTo} disabled={busy} onChange={e=>setDraft(current=>({...current,serialTo:e.target.value}))} placeholder="مثال: 50"/>
      </label>
      <button type="button" disabled={busy} onClick={()=>void add()} className={`${button} justify-center bg-indigo-700 text-white border-indigo-700 hover:bg-indigo-800`}><Plus size={15}/>إضافة دبلك</button>
    </div>}
    {!canCount && <p className="text-xs text-slate-500 dark:text-slate-400">الجرد للعرض فقط؛ لا يمكن تعديل الأرقام بعد الإرسال.</p>}
  </div>;
}
