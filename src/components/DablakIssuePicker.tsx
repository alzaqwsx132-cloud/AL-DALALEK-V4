import { useState } from 'react';
import { fetchDablakForIssue } from '@/lib/vouchers';
import type { DablakFields } from '@/lib/dablak';
import { supabase } from '@/lib/supabase';

async function fetchDepartmentDablak(itemId: string, departmentId: string, filter: string): Promise<DablakFields[]> {
  const { data, error } = await supabase.rpc('dablak_available_for_return', { p_item: itemId, p_department: departmentId, p_number: filter.trim() || null });
  if (error) throw new Error(error.message);
  return ((data ?? []) as { dablak_number: string; serial_from: string; serial_to: string }[])
    .map(row => ({ dablakNumber: row.dablak_number, serialFrom: row.serial_from, serialTo: row.serial_to }));
}

export default function DablakIssuePicker({ itemId, warehouseId, onPick, fromDepartment }: {
  itemId: string; warehouseId: string; fromDepartment?: boolean; onPick:(fields: DablakFields)=>void;
}) {
  const [open,setOpen]=useState(false);
  const [number,setNumber]=useState('');
  const [rows,setRows]=useState<DablakFields[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const search=async(filter:string)=>{
    setBusy(true);
    setError('');
    try { setRows(await (fromDepartment?fetchDepartmentDablak:fetchDablakForIssue)(itemId,warehouseId,filter)); }
    catch(error) { setRows([]); setError(error instanceof Error?error.message:'تعذّر تحميل الدبالك المتاحة.'); }
    finally { setBusy(false); }
  };
  const style='rounded border border-blue-300 px-2 py-1 text-xs text-blue-800 dark:border-slate-500 dark:text-blue-200';
  return <div className="mt-1 space-y-2">
    <button type="button" className={style} aria-expanded={open} onClick={()=>{
      setOpen(!open);
      if(!open) {setNumber(''); void search('');}
    }}>اختيار دبلك</button>
    {open && <div className="min-w-48 space-y-2">
      <label className="block">ابحث برقم الدبلك<input value={number} onChange={event=>setNumber(event.target.value)}
        dir="ltr" className={`${style} block w-full`} inputMode="numeric"/></label>
      <button type="button" className={style} disabled={busy} onClick={()=>void search(number)}>بحث</button>
      {busy ? <p role="status">جاري التحميل…</p> : error ? <p role="alert">{error}</p> : rows.length===0 ? <p>لا توجد دبالك مطابقة متاحة.</p> :
        <ul className="max-h-40 space-y-1 overflow-auto">{rows.map(row=><li key={row.dablakNumber}>
          <button type="button" className={style} onClick={()=>{onPick(row);setOpen(false);}}>
            <bdi dir="ltr">{row.dablakNumber}</bdi> ({row.serialFrom} – {row.serialTo})
          </button>
        </li>)}</ul>}
    </div>}
  </div>;
}
