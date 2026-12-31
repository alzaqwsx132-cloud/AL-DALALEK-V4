import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Item } from '@/lib/supabase';
import { dablakFields, type DablakFields } from '@/lib/dablak';
import { expandDablakSelection, generateDablak, requireBulkDablakQuantity, validateDablakBatch, type DablakRange } from '@/lib/dablakBulk';
import { importDablakExcel } from '@/lib/dablakExcel';

const field = 'voucher-v3-input w-full rounded-lg border border-blue-200 bg-white p-2 text-sm dark:border-slate-600 dark:bg-slate-800';
const button = 'rounded-lg border border-blue-300 px-3 py-2 text-sm font-bold text-blue-800 disabled:opacity-50 dark:border-slate-600 dark:text-blue-200';

export function DablakPreview({ bundles }: {bundles: DablakFields[]}) {
  const [page, setPage] = useState(0);
  const pageSize = 50;
  const active = Math.min(page, Math.ceil(bundles.length/pageSize)-1);
  if (!bundles.length) return null;
  return <div className="space-y-2">
    <p className="font-bold">إجمالي الدفعة {bundles.length.toLocaleString('ar-IQ-u-nu-latn')} دبلك</p>
    <div className="max-h-72 overflow-auto"><table className="w-full text-right text-sm">
      <thead className="sticky top-0 bg-blue-100 dark:bg-slate-700"><tr>{dablakFields.map(({key,label}) => <th key={key} className="p-2">{label}</th>)}</tr></thead>
      <tbody>{bundles.slice(active*pageSize,(active+1)*pageSize).map(row => <tr className="border-b border-slate-200 dark:border-slate-700" key={row.dablakNumber}>
        {dablakFields.map(({key}) => <td key={key} className="p-2"><bdi dir="ltr">{row[key]}</bdi></td>)}
      </tr>)}</tbody>
    </table></div>
    {bundles.length > pageSize && <div className="flex items-center gap-3">
      <button className={button} type="button" disabled={!active} onClick={() => setPage(active-1)}>السابق</button>
      <span>صفحة {active+1} من {Math.ceil(bundles.length/pageSize)}</span>
      <button className={button} type="button" disabled={(active+1)*pageSize>=bundles.length} onClick={() => setPage(active+1)}>التالي</button>
    </div>}
  </div>;
}

export default function DablakBulkPanel({ items, title, routeLabel, resolveMovement, onAdd, replacementCount, onReplace, onClose, numbering, onItemChange }: {
  items: Item[];
  title: string;
  routeLabel: string;
  resolveMovement?: (itemId: string, numbers: string[], signal: AbortSignal) => Promise<DablakFields[]>;
  onAdd: (itemId: string, bundles: DablakFields[]) => void;
  replacementCount?: (itemId: string) => number;
  onReplace?: (itemId: string, bundles: DablakFields[]) => void;
  onClose: () => void;
  numbering?: boolean;
  onItemChange?: (itemId: string) => void;
}) {
  const [itemId,setItemId]=useState('');
  const [ranges,setRanges]=useState<(DablakRange & {paper?:string;count?:string})[]>([{first:'',last:''}]);
  const [paper,setPaper]=useState('');
  const [count,setCount]=useState('');
  const [continuous,setContinuous]=useState(false);
  const [mode,setMode]=useState<'ranges'|'excel'>('ranges');
  const [bundles,setBundles]=useState<DablakFields[]>([]);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const replaceCount = replacementCount?.(itemId) ?? 0;
  const reset=()=>{
    pending.current?.abort();
    pending.current = null;
    setLoading(false);
    setBundles([]);
    setError('');
  };
  const fail=(error:unknown)=>setError(error instanceof Error?error.message:'تعذرت قراءة البيانات.');
  const previewRanges=async()=>{
    reset();
    if (!itemId) { fail(new Error('اختر المادة أولًا.')); return; }
    if (!resolveMovement) {
      try {
        if (numbering) {
          const all = ranges.flatMap(r => generateDablak([{first:r.first,last:r.last.trim()||r.first}], r.paper ?? '', r.count ?? '50'));
          validateDablakBatch(all);
          setBundles(all);
          return;
        }
        if (!continuous) throw new Error('أكد أن أرقام الأوراق المطبوعة متواصلة بين الدبالك حسب ترتيب النطاقات.');
        const generated = generateDablak(ranges, paper, count);
        requireBulkDablakQuantity(generated.length);
        setBundles(generated);
      } catch (error) { fail(error); }
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setLoading(true);
    try {
      const numbers = expandDablakSelection(ranges);
      const found = await resolveMovement(itemId, numbers, request.signal);
      if (pending.current === request) setBundles(found);
    } catch (error) {
      if (pending.current === request) fail(error);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setLoading(false);
      }
    }
  };
  const importFile=async(file:File|undefined)=>{
    reset();
    if (!file) return;
    setLoading(true);
    try {
      const imported = await importDablakExcel(file);
      if (!numbering) requireBulkDablakQuantity(imported.length);
      setBundles(imported);
    }
    catch (error) { fail(error); }
    finally { setLoading(false); }
  };

  return <section className="space-y-4 rounded-xl border border-blue-200 bg-slate-50 p-4 dark:border-slate-600 dark:bg-slate-900">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-bold">{title}</h3>
      <button className={button} type="button" onClick={onClose}>إغلاق</button>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label>المادة<select className={field} value={itemId} disabled={loading} onChange={event=>{setItemId(event.target.value);onItemChange?.(event.target.value);if (resolveMovement) reset();}}>
        <option value="">اختر المادة</option>{items.map(item=><option key={item.id} value={item.id}>{item.name} — {item.code}</option>)}
      </select></label>
      <p><strong>{routeLabel}</strong><span className="block text-xs">{numbering ? 'لا يتغير الرصيد.' : 'الدفعة تبدأ من 2 ق.'}</span></p>
    </div>
    {!resolveMovement && <div className="flex flex-wrap gap-2" aria-label="طريقة إدخال الدفعة">
      <button className={button} type="button" disabled={loading} aria-pressed={mode==='ranges'} onClick={()=>{setMode('ranges');reset();}}>نطاقات متتالية</button>
      <button className={button} type="button" disabled={loading} aria-pressed={mode==='excel'} onClick={()=>{setMode('excel');reset();}}>استيراد Excel</button>
    </div>}
    {mode==='ranges' ? <div className="space-y-3">
      {resolveMovement && <p className="text-sm">أدخل أرقام الدبالك أو نطاقاتها. لاختيار رقم واحد ضمن الدفعة، اترك آخر رقم فارغًا.</p>}
      {ranges.map((range,index)=><div key={index} className="grid items-end gap-2 grid-cols-[1fr_1fr_auto]">
        {([['first','أول رقم دبلك'],['last','آخر رقم دبلك']] as const).map(([key,label])=><label key={key}>{label}<input className={field} dir="ltr" inputMode="numeric" value={range[key]} disabled={loading}
          onChange={event=>{setRanges(current=>current.map((row,i)=>i===index?{...row,[key]:event.target.value}:row));reset();}}/></label>)}
        <button className={button} type="button" aria-label={`حذف النطاق ${index+1}`} disabled={loading || ranges.length===1}
          onClick={()=>{setRanges(current=>current.filter((_,i)=>i!==index));reset();}}><Trash2 size={16}/></button>
        {numbering && ([['paper','أول رقم ورقة'],['count','عدد الأرقام في كل دبلك']] as const).map(([key,label])=><label key={key}>{label}<input className={field} dir="ltr" inputMode="numeric" value={range[key] ?? (key==='count'?'50':'')} disabled={loading}
          onChange={event=>{setRanges(current=>current.map((row,i)=>i===index?{...row,[key]:event.target.value}:row));reset();}}/></label>)}
      </div>)}
      <button className={button} type="button" disabled={loading} onClick={()=>{setRanges(current=>[...current,{first:'',last:''}]);reset();}}><Plus size={15} className="inline"/> إضافة نطاق</button>
      {!resolveMovement && !numbering && <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>أول رقم ورقة<input className={field} dir="ltr" inputMode="numeric" value={paper} onChange={event=>{setPaper(event.target.value);reset();}}/></label>
        <label>عدد الأرقام في كل دبلك<input className={field} dir="ltr" inputMode="numeric" value={count} onChange={event=>{setCount(event.target.value);reset();}}/></label>
      </div>
      <label className="flex gap-2"><input type="checkbox" checked={continuous} onChange={event=>{setContinuous(event.target.checked);reset();}}/> أؤكد أن تسلسل الأوراق المطبوع متواصل بين الدبالك حسب ترتيب النطاقات.</label>
      </>}
      <button className={button} type="button" disabled={loading || !itemId} onClick={()=>void previewRanges()}>معاينة الدفعة</button>
    </div> : <label className="block">ملف Excel (.xlsx)<input className={field} type="file" accept=".xlsx" disabled={loading} onChange={event=>void importFile(event.target.files?.[0])}/>
      <span className="block text-xs">صف لكل دبلك. الأعمدة هي رقم الدبلك، التسلسل من، التسلسل إلى.</span>
    </label>}
    {loading && <p role="status">{resolveMovement ? 'جاري التحقق من توفر الدبالك…' : 'جاري قراءة الملف…'}</p>}
    {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    <DablakPreview bundles={bundles}/>
    {bundles.length > 0 && <div className="flex flex-wrap items-center gap-2">
      <button className={button} type="button" disabled={!itemId || loading} onClick={()=>onAdd(itemId,bundles)}>{numbering ? 'حفظ الترقيم' : 'إضافة الدفعة إلى السند'}</button>
      {onReplace && replaceCount > 0 && <button className={button} type="button" disabled={loading} onClick={() => onReplace(itemId, bundles)}>
        استبدال أسطر المادة في هذا المسار بالدفعة ({replaceCount})
      </button>}
    </div>}
  </section>;
}
