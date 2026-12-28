import { useEffect, useState } from 'react';
import DablakBulkPanel from '@/components/DablakBulkPanel';
import { fetchItems } from '@/lib/database';
import { supabase, type Item } from '@/lib/supabase';
import type { DablakFields } from '@/lib/dablak';

const field = 'voucher-v3-input w-full rounded-lg border border-blue-200 bg-white p-2 text-sm dark:border-slate-600 dark:bg-slate-800';

export default function DablakNumberingPanel({ warehouses, onClose }: { warehouses: {id:string;name:string}[]; onClose: () => void }) {
  const [items,setItems]=useState<Item[]>([]);
  const [warehouse,setWarehouse]=useState('');
  const [item,setItem]=useState('');
  const [remaining,setRemaining]=useState<number|null>(null);
  const [wrong,setWrong]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [version,setVersion]=useState(0);
  useEffect(()=>{ fetchItems().then(setItems).catch(()=>setMessage('تعذر تحميل المواد.')); },[]);
  useEffect(()=>{
    setRemaining(null);
    if (!warehouse || !item) return;
    let active=true;
    void supabase.rpc('dablak_unnumbered_count',{p_item:item,p_warehouse:warehouse}).then(({data,error})=>{
      if (!active) return;
      if (error) setMessage(error.message); else setRemaining(Number(data));
    });
    return ()=>{active=false;};
  },[warehouse,item,version]);

  const run=async(name:string,args:Record<string,unknown>,done:string)=>{
    setBusy(true); setMessage('');
    const {error}=await supabase.rpc(name,args);
    setBusy(false);
    if (error) { setMessage(error.message); return false; }
    setMessage(done); setVersion(v=>v+1); return true;
  };
  const save=(itemId:string,bundles:DablakFields[])=>{
    if (busy) return;
    if (!warehouse) { setMessage('اختر المخزن أولًا.'); return; }
    void run('dablak_register_existing',{p_item:itemId,p_warehouse:warehouse,p_bundles:bundles},`تم ترقيم ${bundles.length} دبلك.`);
  };

  return <div className="space-y-3 text-gray-800 dark:text-slate-100">
    <div className="grid gap-3 sm:grid-cols-2">
      <label>المخزن<select className={field} value={warehouse} onChange={e=>{setWarehouse(e.target.value);setMessage('');}}>
        <option value="">اختر المخزن</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
    </div>
    {remaining!==null && <p className="font-bold">غير المرقم في هذا المخزن: {remaining}</p>}
    {message && <p role="status" className="font-bold">{message}</p>}
    <DablakBulkPanel numbering title="ترقيم الدبالك الموجودة" routeLabel="الموجود في المخزن" items={items} onAdd={save} onItemChange={id=>{setItem(id);setMessage('');}} onClose={onClose}/>
    <div className="flex flex-wrap items-end gap-2">
      <label>حذف رقم مسجل خطأ<input className={field} dir="ltr" value={wrong} onChange={e=>setWrong(e.target.value)}/></label>
      <button type="button" className="rounded-lg border px-3 py-2" disabled={busy||!item||!wrong.trim()}
        onClick={()=>void run('dablak_unregister_existing',{p_item:item,p_number:wrong},'تم حذف الرقم.').then(ok=>{if(ok)setWrong('');})}>حذف</button>
    </div>
  </div>;
}
