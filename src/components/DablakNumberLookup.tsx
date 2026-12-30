import { useEffect, useState } from 'react';
import { dablakNumberPattern, type DablakFields } from '@/lib/dablak';
import { fetchDablakHistory } from '@/lib/dablakHistory';
import { resolveDablakSerial } from '@/lib/dablakLookup';
import { fetchDablakForMovement } from '@/lib/vouchers';
import type { TransactionType } from '@/lib/supabase';

export default function DablakNumberLookup({
  rowId, number, source, itemId, voucherId, viewTypes, onResolved, type, destination,
}: {
  rowId: string;
  number: string;
  source: string | null;
  itemId: string;
  voucherId?: string;
  viewTypes: string;
  type: TransactionType;
  destination: string | null;
  onResolved: (rowId: string, number: string, itemId: string, source: string, fields: DablakFields) => void;
}) {
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const validNumber = dablakNumberPattern(number) !== null;

  useEffect(() => {
    if (!validNumber || !itemId || !source) return;
    const request = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const records = await fetchDablakHistory(number, viewTypes ? viewTypes.split(',') as TransactionType[] : [], request.signal, itemId);
        let fields: DablakFields;
        try {
          fields = resolveDablakSerial(records, source, voucherId);
        } catch (missing) {
          // Numbers registered without a receipt voucher are only known to the database.
          if (type === 'receipt' || !destination) throw missing;
          const [found] = await fetchDablakForMovement(type, itemId, source.split(':')[1], destination.split(':')[1], [number])
            .catch(() => { throw missing; });
          fields = found;
        }
        if (!request.signal.aborted) onResolved(rowId, number, itemId, source, fields);
      } catch (failure) {
        if (!request.signal.aborted) {
          setError(failure instanceof Error && failure.name === 'Error' ? failure.message : 'تعذّر جلب التسلسل. تحقق من الاتصال وأعد المحاولة.');
        }
      }
    }, 320);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [rowId, number, validNumber, source, itemId, voucherId, viewTypes, onResolved, type, destination, retry]);

  if (!validNumber) return <span role="status" className="block text-xs text-red-700 dark:text-red-300">أدخل أرقامًا فقط.</span>;
  if (!itemId || !source) return <span role="status" className="block text-xs text-slate-600 dark:text-slate-300">اختر المادة والمصدر لجلب التسلسل.</span>;
  if (error) return <div className="space-y-1 text-xs">
    <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>
    <button type="button" className="text-blue-700 underline dark:text-blue-300" onClick={() => { setError(''); setRetry(value => value + 1); }}>إعادة المحاولة</button>
  </div>;
  return <span role="status" className="block text-xs text-slate-600 dark:text-slate-300">جاري جلب التسلسل…</span>;
}
