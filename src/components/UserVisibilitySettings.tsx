import { useEffect, useState, type FormEvent } from 'react';
import { describeDatabaseError, fetchDepartments, fetchItems } from '@/lib/database';
import { supabase } from '@/lib/supabase';
import { inventorySessionsEnabled } from '@/lib/inventorySession';
import { stocktakeRpc } from '@/lib/stocktakeAccount';
import { useToast } from '@/components/Toast';

type Scope = { limited: boolean; ids: string[] };
type Visibility = { items: Scope; departments: Scope };
type Option = { id: string; name: string; code: string };
const initialScope = { limited: false, ids: [] };

function ScopeField({ title, options, value, onChange }: {
  title: string; options: Option[]; value: Scope; onChange: (scope: Scope) => void;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase('ar-u-nu-latn');
  const visible = options.filter(row => `${row.name} ${row.code}`.toLocaleLowerCase('ar-u-nu-latn').includes(query));
  return (
    <fieldset className="min-w-0 rounded-xl border border-slate-200 p-3 dark:border-slate-600">
      <legend className="px-1 text-sm font-bold">{title}</legend>
      <label className="flex gap-2 items-center text-sm">
        <input type="checkbox" checked={value.limited}
          onChange={event => onChange({ ...value, limited: event.target.checked })} />
        إظهار المحدد فقط
      </label>
      {value.limited && <div className="mt-3">
        <label className="block text-sm">بحث في {title}
          <input value={search} onChange={event => setSearch(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-600 dark:bg-slate-700" />
        </label>
        <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
          {visible.map(row => <li key={row.id}><label className="flex items-start gap-2 rounded p-1.5 text-sm hover:bg-slate-100 dark:hover:bg-slate-700">
            <input type="checkbox" checked={value.ids.includes(row.id)}
              onChange={event => onChange({ ...value, ids: event.target.checked ? [...value.ids, row.id] : value.ids.filter(id => id !== row.id) })} />
            <span>{row.name} <bdi className="text-slate-500 dark:text-slate-300">{row.code}</bdi></span>
          </label></li>)}
        </ul>
        {visible.length === 0 && <p className="py-2 text-sm">لا توجد نتائج مطابقة.</p>}
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">المحدد: {value.ids.length.toLocaleString('ar-IQ-u-nu-latn')}</p>
      </div>}
    </fieldset>
  );
}

async function loadVisibility(userId: string): Promise<Visibility> {
  const args = { p_user_id: userId };
  if (!inventorySessionsEnabled) return stocktakeRpc<Visibility>('app_get_user_visibility', args);
  const { data, error } = await supabase.rpc('get_user_visibility', args);
  if (error) throw error;
  return data as Visibility;
}

export default function UserVisibilitySettings({ userId }: { userId: string }) {
  const { show } = useToast();
  const [visibility, setVisibility] = useState<Visibility>({ items: initialScope, departments: initialScope });
  const [options, setOptions] = useState<{ items: Option[]; departments: Option[] } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    Promise.all([fetchItems(), fetchDepartments(), loadVisibility(userId)])
      .then(([items, departments, config]) => {
        if (!active) return;
        setOptions({ items, departments });
        setVisibility(config);
      })
      .catch(error => { if (active) setLoadError(describeDatabaseError(error)); });
    return () => { active = false; };
  }, [userId]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !options) return;
    setSaving(true);
    try {
      const args = {
        p_user_id: userId,
        p_limit_items: visibility.items.limited, p_items: visibility.items.ids,
        p_limit_departments: visibility.departments.limited, p_departments: visibility.departments.ids,
      };
      if (inventorySessionsEnabled) {
        const { error } = await supabase.rpc('set_user_visibility', args);
        if (error) throw error;
      } else await stocktakeRpc('app_set_user_visibility', args);
      show('تم حفظ الأصناف والأقسام الظاهرة للمستخدم');
    } catch (error) {
      show(describeDatabaseError(error), 'error');
    } finally {
      setSaving(false);
    }
  }

  return <section className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-700">
    <h3 className="mb-1 text-sm font-bold">الأصناف والأقسام الظاهرة</h3>
    <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">عند تفعيل التخصيص، تظهر السجلات المحددة فقط. إذا كانت القائمة فارغة فلن يظهر أي سجل منها.</p>
    {loadError ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{loadError}</p>
      : options ? <form onSubmit={save}>
        <div className="grid gap-3 sm:grid-cols-2">
          <ScopeField title="الأصناف" options={options.items} value={visibility.items} onChange={items => setVisibility(current => ({ ...current, items }))} />
          <ScopeField title="الأقسام" options={options.departments} value={visibility.departments} onChange={departments => setVisibility(current => ({ ...current, departments }))} />
        </div>
        <button type="submit" disabled={saving} className="mt-3 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {saving ? 'جارٍ الحفظ' : 'حفظ الأصناف والأقسام الظاهرة'}
        </button>
      </form> : <p role="status" className="text-sm">جارٍ تحميل الأصناف والأقسام…</p>}
  </section>;
}
