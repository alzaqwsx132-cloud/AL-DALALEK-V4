import { useEffect, useState } from 'react';
import Modal from '@/components/Modal';
import { supabase } from '@/lib/supabase';

type Row = { item_id: string; code: string; name: string; unit: string | null; quantity: number; numbers: string[] };

// Consecutive dablak numbers are shown as one range.
function ranges(numbers: string[]) {
  const n = numbers.map(Number).sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < n.length; i++) {
    let j = i;
    while (n[j + 1] === n[j] + 1) j++;
    out.push(i === j ? String(n[i]) : `${n[i]}–${n[j]}`);
    i = j;
  }
  return out.join('، ');
}

export default function WarehouseContents({ warehouse, onClose }: { warehouse: { id: string; name: string }; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void supabase.rpc('warehouse_contents', { p_warehouse: warehouse.id }).then(({ data, error }) => {
      if (!active) return;
      if (error) setError(error.message); else setRows((data ?? []) as Row[]);
    });
    return () => { active = false; };
  }, [warehouse.id]);

  return (
    <Modal open onClose={onClose} title={`محتويات المستودع: ${warehouse.name}`}>
      <div className="max-h-[70vh] overflow-auto text-gray-800 dark:text-slate-100">
        {error ? <p role="alert">{error}</p> : !rows ? <p>جاري التحميل…</p> : rows.length === 0 ? <p>المستودع فارغ.</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-right"><th className="p-2">رقم المادة</th><th className="p-2">المادة</th><th className="p-2">الكمية</th></tr></thead>
            <tbody>{rows.map(row => (
              <tr key={row.item_id} className="border-t border-gray-200 dark:border-slate-700 align-top">
                <td className="p-2 font-mono" dir="ltr">{row.code}</td>
                <td className="p-2">
                  {row.name}
                  {row.numbers.length > 0 && <details className="mt-1">
                    <summary className="cursor-pointer text-blue-700 dark:text-blue-300">أرقام الدبالك ({row.numbers.length})</summary>
                    <p className="mt-1 leading-7" dir="rtl"><bdi>{ranges(row.numbers)}</bdi></p>
                  </details>}
                </td>
                <td className="p-2 font-bold">{Number(row.quantity)} {row.unit}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
