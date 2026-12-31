import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useToast } from '@/components/Toast';
import { DablakPreview } from '@/components/DablakBulkPanel';
import {
  deleteInventoryCountDablak,
  saveInventoryCountDablak,
  saveInventoryCountDablakBatch,
  type InventoryCountDablakLine,
} from '@/lib/inventoryCounts';
import { emptyDablak, validateDablak, type DablakFields } from '@/lib/dablak';
import {
  generateDablak,
  requireBulkDablakQuantity,
  validateDablakBatch,
  type DablakRange,
} from '@/lib/dablakBulk';
import { importDablakExcel } from '@/lib/dablakExcel';

const field = 'w-full rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-slate-100 px-3 py-2 text-sm';
const button = 'inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-600 disabled:opacity-40';
const bulkButton = 'rounded-lg border border-blue-300 px-3 py-2 text-sm font-bold text-blue-800 disabled:opacity-50 dark:border-slate-600 dark:text-blue-200';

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
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkMode, setBulkMode] = useState<'ranges' | 'excel'>('ranges');
  const [ranges, setRanges] = useState<DablakRange[]>([{ first: '', last: '' }]);
  const [firstPaper, setFirstPaper] = useState('');
  const [papersPerBundle, setPapersPerBundle] = useState('');
  const [continuous, setContinuous] = useState(false);
  const [bulkBundles, setBulkBundles] = useState<DablakFields[]>([]);
  const [bulkError, setBulkError] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const existingBundles = rows.map(row => ({
    dablakNumber: row.dablak_number,
    serialFrom: row.serial_from,
    serialTo: row.serial_to,
  }));

  const resetBulkPreview = () => {
    setBulkBundles([]);
    setBulkError('');
  };

  const validateAgainstExisting = (bundles: DablakFields[]) => {
    validateDablakBatch([...existingBundles, ...bundles]);
  };

  const add = async () => {
    if (!canEdit || !canCount || busy) return;
    if (!draft.dablakNumber.trim() || !draft.serialFrom.trim() || !draft.serialTo.trim()) {
      show('أكمل رقم الدبلك وبداية التسلسل ونهايته.', 'error');
      return;
    }
    const error = validateDablak(draft, 1);
    if (error) { show(error, 'error'); return; }
    try {
      validateAgainstExisting([draft]);
    } catch (error) {
      show(error instanceof Error ? error.message : 'بيانات الدبلك مكررة أو متداخلة.', 'error');
      return;
    }
    setBusy(true);
    try {
      const id = await saveInventoryCountDablak(
        countId,
        itemId,
        draft.dablakNumber.trim(),
        draft.serialFrom.trim(),
        draft.serialTo.trim(),
      );
      onRowsChange([...rows, {
        id,
        dablak_number: draft.dablakNumber.trim(),
        serial_from: draft.serialFrom.trim(),
        serial_to: draft.serialTo.trim(),
      }]);
      setDraft({ ...emptyDablak });
      show('تم تسجيل الدبلك ضمن الجرد فقط، دون تغيير رصيد المستودع');
    } catch (error) {
      show(error instanceof Error ? error.message : 'تعذر حفظ رقم الدبلك', 'error');
    } finally {
      setBusy(false);
    }
  };

  const previewRanges = () => {
    resetBulkPreview();
    try {
      if (!continuous) {
        throw new Error('أكد أن تسلسل الأوراق متواصل بين الدبالك حسب ترتيب النطاقات.');
      }
      const generated = generateDablak(ranges, firstPaper, papersPerBundle);
      requireBulkDablakQuantity(generated.length);
      validateAgainstExisting(generated);
      setBulkBundles(generated);
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : 'تعذرت معاينة الدفعة.');
    }
  };

  const importFile = async (file: File | undefined) => {
    resetBulkPreview();
    if (!file) return;
    setBulkBusy(true);
    try {
      const imported = await importDablakExcel(file);
      requireBulkDablakQuantity(imported.length);
      validateAgainstExisting(imported);
      setBulkBundles(imported);
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : 'تعذرت قراءة ملف Excel.');
    } finally {
      setBulkBusy(false);
    }
  };

  const saveBulk = async () => {
    if (!canEdit || !canCount || bulkBusy || bulkBundles.length < 2) return;
    setBulkBusy(true);
    try {
      const saved = await saveInventoryCountDablakBatch(countId, itemId, bulkBundles);
      onRowsChange([...rows, ...saved]);
      setBulkBundles([]);
      setBulkError('');
      setRanges([{ first: '', last: '' }]);
      setFirstPaper('');
      setPapersPerBundle('');
      setContinuous(false);
      show('تم تسجيل ' + saved.length.toLocaleString('ar-IQ-u-nu-latn') + ' دبلك بالجملة ضمن الجرد فقط، دون تغيير رصيد المستودع.');
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : 'تعذر حفظ الدفعة؛ لم يتم اعتماد أي جزء منها.');
    } finally {
      setBulkBusy(false);
    }
  };

  const remove = async (row: InventoryCountDablakLine) => {
    if (!canEdit || !canCount || busy || bulkBusy || !window.confirm('حذف تسجيل هذا الدبلك من الجرد؟ لن يتغير رصيد المستودع.')) return;
    setBusy(true);
    try {
      await deleteInventoryCountDablak(row.id);
      onRowsChange(rows.filter(entry => entry.id !== row.id));
      show('تم حذف تسجيل الدبلك من الجرد');
    } catch (error) {
      show(error instanceof Error ? error.message : 'تعذر حذف التسجيل', 'error');
    } finally {
      setBusy(false);
    }
  };

  return <div className="space-y-3 rounded-lg border border-indigo-200 dark:border-slate-600 bg-indigo-50/50 dark:bg-slate-900/50 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h4 className="font-bold text-sm text-slate-800 dark:text-slate-100">أرقام الدبالك الموجودة فعلياً في المستودع</h4>
        <p className="text-xs text-slate-600 dark:text-slate-300">سجّل المتبقي غير المصروف فقط. هذا سجل جرد مستقل ولا ينشئ سند إدخال ولا يغيّر الكمية.</p>
      </div>
      <span className="rounded-full bg-white dark:bg-slate-700 px-3 py-1 text-xs font-bold">{rows.length.toLocaleString('ar-IQ-u-nu-latn')} دبلك مسجل</span>
    </div>

    {rows.length > 0 && <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-xs">
        <thead><tr className="text-right text-slate-600 dark:text-slate-300">{['رقم الدبلك','التسلسل من','التسلسل إلى',''].map(label=><th key={label} className="p-2">{label}</th>)}</tr></thead>
        <tbody>{rows.map(row=><tr key={row.id} className="border-t border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100">
          <td className="p-2"><bdi dir="ltr">{row.dablak_number}</bdi></td>
          <td className="p-2"><bdi dir="ltr">{row.serial_from}</bdi></td>
          <td className="p-2"><bdi dir="ltr">{row.serial_to}</bdi></td>
          <td className="p-2 text-left print:hidden">{canEdit && canCount && <button type="button" disabled={busy || bulkBusy} onClick={()=>void remove(row)} className="rounded p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30" aria-label={'حذف الدبلك ' + row.dablak_number}><Trash2 size={15}/></button>}</td>
        </tr>)}</tbody>
      </table>
    </div>}

    {canEdit && canCount && <div className="space-y-3 print:hidden">
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
        <label className="text-xs font-medium text-slate-700 dark:text-slate-200">رقم الدبلك
          <input className={field} inputMode="numeric" dir="ltr" value={draft.dablakNumber} disabled={busy || bulkBusy} onChange={e=>setDraft(current=>({...current,dablakNumber:e.target.value}))} placeholder="مثال: 1"/>
        </label>
        <label className="text-xs font-medium text-slate-700 dark:text-slate-200">التسلسل من
          <input className={field} inputMode="numeric" dir="ltr" value={draft.serialFrom} disabled={busy || bulkBusy} onChange={e=>setDraft(current=>({...current,serialFrom:e.target.value}))} placeholder="مثال: 1"/>
        </label>
        <label className="text-xs font-medium text-slate-700 dark:text-slate-200">التسلسل إلى
          <input className={field} inputMode="numeric" dir="ltr" value={draft.serialTo} disabled={busy || bulkBusy} onChange={e=>setDraft(current=>({...current,serialTo:e.target.value}))} placeholder="مثال: 50"/>
        </label>
        <button type="button" disabled={busy || bulkBusy} onClick={()=>void add()} className={button + ' justify-center bg-indigo-700 text-white border-indigo-700 hover:bg-indigo-800'}><Plus size={15}/>إضافة دبلك واحد</button>
      </div>

      <button type="button" className={bulkButton} disabled={busy || bulkBusy} onClick={()=>{setBulkOpen(open=>!open);resetBulkPreview();}}>
        {bulkOpen ? 'إخفاء الإدخال بالجملة' : 'الإدخال بالجملة'}
      </button>

      {bulkOpen && <section className="space-y-3 rounded-xl border border-blue-200 bg-slate-50 p-3 dark:border-slate-600 dark:bg-slate-900">
        <div>
          <h5 className="font-bold text-sm text-slate-800 dark:text-slate-100">تسجيل أرقام الدبالك بالجملة</h5>
          <p className="text-xs text-slate-600 dark:text-slate-300">يمكنك توليد الأرقام من نطاقات متتالية أو استيراد ملف Excel، ثم مراجعة الدفعة قبل حفظها.</p>
        </div>

        <div className="flex flex-wrap gap-2" aria-label="طريقة الإدخال بالجملة">
          <button className={bulkButton} type="button" disabled={bulkBusy} aria-pressed={bulkMode==='ranges'} onClick={()=>{setBulkMode('ranges');resetBulkPreview();}}>نطاقات متتالية</button>
          <button className={bulkButton} type="button" disabled={bulkBusy} aria-pressed={bulkMode==='excel'} onClick={()=>{setBulkMode('excel');resetBulkPreview();}}>استيراد Excel</button>
        </div>

        {bulkMode==='ranges' ? <div className="space-y-3">
          <div className="space-y-2">
            {ranges.map((range,index)=><div key={index} className="grid items-end gap-2 grid-cols-[1fr_1fr_auto]">
              {([['first','أول رقم دبلك'],['last','آخر رقم دبلك']] as const).map(([key,label])=><label key={key} className="text-xs font-medium text-slate-700 dark:text-slate-200">{label}
                <input className={field} dir="ltr" inputMode="numeric" value={range[key]} disabled={bulkBusy} onChange={event=>{setRanges(current=>current.map((row,i)=>i===index?{...row,[key]:event.target.value}:row));resetBulkPreview();}}/>
              </label>)}
              <button className={bulkButton} type="button" aria-label={'حذف النطاق ' + (index+1)} disabled={bulkBusy || ranges.length===1} onClick={()=>{setRanges(current=>current.filter((_,i)=>i!==index));resetBulkPreview();}}><Trash2 size={16}/></button>
            </div>)}
          </div>
          <button className={bulkButton} type="button" disabled={bulkBusy} onClick={()=>{setRanges(current=>[...current,{first:'',last:''}]);resetBulkPreview();}}><Plus size={15} className="inline"/> إضافة نطاق</button>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-slate-700 dark:text-slate-200">أول رقم تسلسل
              <input className={field} dir="ltr" inputMode="numeric" value={firstPaper} disabled={bulkBusy} onChange={event=>{setFirstPaper(event.target.value);resetBulkPreview();}} placeholder="مثال: 1"/>
            </label>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-200">عدد الوصولات في كل دبلك
              <input className={field} dir="ltr" inputMode="numeric" value={papersPerBundle} disabled={bulkBusy} onChange={event=>{setPapersPerBundle(event.target.value);resetBulkPreview();}} placeholder="مثال: 50"/>
            </label>
          </div>
          <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="mt-0.5" checked={continuous} disabled={bulkBusy} onChange={event=>{setContinuous(event.target.checked);resetBulkPreview();}}/>
            <span>أؤكد أن تسلسل الوصولات متواصل بين الدبالك حسب ترتيب النطاقات.</span>
          </label>
          <button className={bulkButton} type="button" disabled={bulkBusy} onClick={previewRanges}>معاينة الدفعة</button>
        </div> : <label className="block space-y-1 text-xs font-medium text-slate-700 dark:text-slate-200">
          ملف Excel (.xlsx)
          <input className={field} type="file" accept=".xlsx" disabled={bulkBusy} onChange={event=>void importFile(event.target.files?.[0])}/>
          <span className="block font-normal text-slate-500 dark:text-slate-400">يحتوي الصف الأول على الأعمدة: رقم الدبلك، التسلسل من، التسلسل إلى. كل صف يمثل دبلكاً واحداً.</span>
        </label>}

        {bulkBusy && <p role="status" className="text-xs text-slate-600 dark:text-slate-300">جارٍ حفظ الدفعة أو قراءة الملف…</p>}
        {bulkError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{bulkError}</p>}
        <DablakPreview bundles={bulkBundles}/>
        {bulkBundles.length > 0 && <div className="flex flex-wrap items-center gap-2">
          <button className={bulkButton + ' bg-blue-700 text-white'} type="button" disabled={bulkBusy} onClick={()=>void saveBulk()}>
            إضافة الدفعة إلى الجرد ({bulkBundles.length.toLocaleString('ar-IQ-u-nu-latn')} دبلك)
          </button>
          <button className={bulkButton} type="button" disabled={bulkBusy} onClick={resetBulkPreview}>إلغاء المعاينة</button>
        </div>}
        <p className="text-xs text-slate-500 dark:text-slate-400">الدفعة تبدأ من دبلكين وتصل إلى 5000 دبلك. يحفظ النظام كامل الدفعة أو لا يحفظ أي جزء منها عند وجود خطأ.</p>
      </section>}
    </div>}

    {!canCount && <p className="text-xs text-slate-500 dark:text-slate-400">الجرد للعرض فقط؛ لا يمكن تعديل الأرقام بعد الإرسال.</p>}
  </div>;
}
