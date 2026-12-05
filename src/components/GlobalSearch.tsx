import { useEffect, useState } from 'react';
import { Building2, FileText, Package, Search, Warehouse as WarehouseIcon } from 'lucide-react';
import { transactionTypes } from '@/lib/voucherTypes';
import { supabase, type TransactionType } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';

type SearchVoucher = { id: string; voucher_number: string; voucher_type: TransactionType; voucher_date: string };
type NameMatch = { id: string; name: string; code: string };
type Matches = { vouchers: SearchVoucher[]; items: NameMatch[]; warehouses: NameMatch[]; departments: NameMatch[] };
const empty = (): Matches => ({ vouchers: [], items: [], warehouses: [], departments: [] });

export default function GlobalSearch({ onNavigate, onOpenVoucher }: { onNavigate: (page: string) => void; onOpenVoucher: (id: string) => void }) {
  const { hasPermission, hasTransactionTypePermission } = useAuth();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Matches>(empty);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const term = query.trim();
  const voucherScope = transactionTypes.filter(type => hasTransactionTypePermission(type,'view')).join(',');
  const canItems = hasPermission('items','view');
  const canWarehouses = hasPermission('warehouses','view');
  const canDepartments = hasPermission('departments','view');

  useEffect(() => {
    if (!active || term.length < 2) { setResults(empty()); setBusy(false); return; }
    let valid = true;
    const timer = setTimeout(async () => {
      setBusy(true);
      const pattern = `%${term.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
      try {
        const [v, i, iCode, w, d] = await Promise.all([
          voucherScope ? supabase.from('vouchers').select('id,voucher_number,voucher_type,voucher_date').in('voucher_type', voucherScope.split(',')).ilike('voucher_number', pattern).order('voucher_date', { ascending: false }).limit(20) : Promise.resolve({ data: [] }),
          canItems ? supabase.from('items').select('id,name,code').ilike('name', pattern).limit(12) : Promise.resolve({ data: [] }),
          canItems ? supabase.from('items').select('id,name,code').ilike('code', pattern).limit(12) : Promise.resolve({ data: [] }),
          canWarehouses ? supabase.from('warehouses').select('id,name,code').ilike('name', pattern).limit(10) : Promise.resolve({ data: [] }),
          canDepartments ? supabase.from('departments').select('id,name,code').ilike('name', pattern).limit(10) : Promise.resolve({ data: [] }),
        ]);
        if (!valid) return;
        setResults({
          vouchers: ((v.data ?? []) as SearchVoucher[]),
          items: Array.from(new Map(([...(i.data ?? []), ...(iCode.data ?? [])] as NameMatch[]).map((row) => [row.id, row])).values()), warehouses: (w.data ?? []) as NameMatch[], departments: (d.data ?? []) as NameMatch[],
        });
      } catch { if (valid) setResults(empty()); }
      finally { if (valid) setBusy(false); }
    }, 300);
    return () => { valid = false; clearTimeout(timer); };
  }, [active, term, voucherScope, canItems, canWarehouses, canDepartments]);

  const close = () => { setActive(false); setQuery(''); };
  const visible = {
    vouchers: results.vouchers.filter(row => hasTransactionTypePermission(row.voucher_type, 'view')),
    items: canItems ? results.items : [],
    warehouses: canWarehouses ? results.warehouses : [],
    departments: canDepartments ? results.departments : [],
  };
  const count = visible.vouchers.length + visible.items.length + visible.warehouses.length + visible.departments.length;
  if (!voucherScope && !canItems && !canWarehouses && !canDepartments) return null;
  return <div dir="rtl" className="relative flex-1 w-full max-w-xl min-w-[130px]" role="search">
    <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 pointer-events-none dark:text-slate-300"/>
    <input value={query} onChange={(e) => setQuery(e.target.value)} onFocus={() => setActive(true)} onBlur={() => setTimeout(() => setActive(false), 190)}
      onKeyDown={event => { if (event.key === 'Escape') close(); }} type="search" autoComplete="off" aria-label="بحث شامل في النظام" placeholder="بحث شامل (سندات، مواد، مستودعات، أقسام...)"
      className="w-full rounded-xl border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-700 text-slate-900 dark:text-white text-sm pr-9 pl-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />
    {active && term.length >= 2 && <div role="group" aria-label="نتائج البحث" className="absolute top-full mt-2 right-0 left-0 z-50 bg-white dark:bg-slate-800 border border-blue-200 dark:border-slate-600 shadow-xl rounded-xl max-h-[65vh] overflow-auto p-2 text-slate-900 dark:text-slate-100">
      {busy && <p className="p-3 text-sm">جارٍ البحث...</p>}
      {!busy && count === 0 && <p className="p-3 text-sm text-slate-500 dark:text-slate-300">لا توجد نتائج مطابقة</p>}
      {visible.vouchers.map((v) => <button key={v.id} type="button" onMouseDown={(e) => e.preventDefault()}
        onClick={() => { onOpenVoucher(v.id); close(); }} className="w-full flex text-right items-center gap-2 px-3 py-2 rounded-lg hover:bg-blue-50 dark:hover:bg-slate-700 text-sm"><FileText className="w-4 h-4 text-blue-600 dark:text-blue-300"/>فتح السند {v.voucher_number}<span className="text-xs text-slate-400 mr-auto dark:text-slate-300">{v.voucher_date}</span></button>)}
      {([{ list: visible.items, icon: Package, page: 'items', label: 'صنف' }, { list: visible.warehouses, icon: WarehouseIcon, page: 'warehouses', label: 'مستودع' }, { list: visible.departments, icon: Building2, page: 'departments', label: 'قسم' }] as const).map(({ list, icon: Icon, page, label }) => list.map((i) => <button type="button" key={`${page}:${i.id}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { onNavigate(page); close(); }} className="w-full flex items-center gap-2 text-right px-3 py-2 rounded-lg hover:bg-blue-50 dark:hover:bg-slate-700 text-sm"><Icon className="w-4 h-4 text-blue-600 dark:text-blue-300"/>{label}: {i.name}</button>))}
    </div>}
  </div>;
}
