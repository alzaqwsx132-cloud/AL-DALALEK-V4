import { useEffect, useState, type FormEvent } from 'react';
import { Eye, Search } from 'lucide-react';
import { dablakNumberPattern } from '@/lib/dablak';
import { fetchDablakHistory, type DablakHistoryEntry } from '@/lib/dablakHistory';
import type { TransactionType } from '@/lib/supabase';
import { voucherLocations } from '@/lib/voucherLocations';
import { VoucherStatusBadge, VoucherTypeBadge } from '@/components/VoucherBadges';

type Results =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; number: string; entries: DablakHistoryEntry[] };

const dateTime = new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' });
const head = 'px-3 py-2 text-right text-xs font-semibold text-slate-600 dark:text-slate-200';

export default function DablakHistoryPanel({ viewTypes, revision, onOpen }: {
  viewTypes: string;
  revision: number;
  onOpen: (voucherId: string) => Promise<void>;
}) {
  const [number, setNumber] = useState('');
  const [results, setResults] = useState<Results>({ state: 'idle' });
  const [itemId, setItemId] = useState('');
  const [searchRequest, setSearchRequest] = useState<{ number: string } | null>(null);

  useEffect(() => {
    if (!searchRequest) return;
    const request = new AbortController();
    const requested = searchRequest.number;
    setResults({ state: 'loading' });
    void fetchDablakHistory(requested, viewTypes.split(',') as TransactionType[], request.signal)
      .then(entries => {
        if (!request.signal.aborted) setResults({ state: 'ready', number: requested, entries });
      })
      .catch(() => {
        if (!request.signal.aborted) {
          setResults({ state: 'error', message: 'تعذّر جلب سجل الدبلك. تحقق من الاتصال وصلاحية العرض ثم أعد البحث.' });
        }
      });
    return () => request.abort();
  }, [searchRequest, viewTypes, revision]);

  const clear = () => {
    setSearchRequest(null);
    setResults({ state: 'idle' });
    setItemId('');
  };

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const requested = number.trim();
    if (!dablakNumberPattern(requested)) {
      clear();
      setResults({ state: 'error', message: 'أدخل رقم الدبلك بالأرقام فقط (حتى 100 خانة).' });
      return;
    }
    setResults({ state: 'loading' });
    setItemId('');
    setSearchRequest({ number: requested });
  };

  const materials = results.state === 'ready'
    ? [...new Map(results.entries.map(entry => [entry.item_id, entry.items?.name ?? 'صنف غير معروف']))]
    : [];
  const materialFilter = materials.some(([id]) => id === itemId) ? itemId : '';
  const shown = results.state === 'ready' ? results.entries.filter(entry => !materialFilter || entry.item_id === materialFilter) : [];

  return <section aria-labelledby="dablak-history-title" className="print:hidden rounded-xl border border-blue-200 bg-white p-4 shadow-sm dark:border-slate-600 dark:bg-slate-800">
    <h2 id="dablak-history-title" className="text-base font-bold text-slate-900 dark:text-slate-100">سجل الدبلك</h2>
    <form onSubmit={search} className="mt-3 flex flex-wrap items-end gap-2">
      <label className="min-w-40 max-w-xs flex-1 text-sm font-medium text-slate-700 dark:text-slate-200">
        رقم الدبلك
        <input value={number} onChange={event => { setNumber(event.target.value); clear(); }}
          dir="ltr" inputMode="numeric" maxLength={100} placeholder="00516"
          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-500 dark:bg-slate-900 dark:text-slate-100" />
      </label>
      <button type="submit" disabled={results.state === 'loading'} className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60">
        <Search className="size-4" /> بحث
      </button>
      {number && <button type="button" onClick={() => { setNumber(''); clear(); }} className="rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700">مسح</button>}
    </form>
    {results.state === 'loading' && <p role="status" className="mt-3 text-sm text-slate-600 dark:text-slate-300">جاري البحث…</p>}
    {results.state === 'error' && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{results.message}</p>}
    {results.state === 'ready' && (
      shown.length === 0 ? <p role="status" className="mt-3 text-sm text-slate-600 dark:text-slate-300">لا توجد حركات مسجلة بهذا الرقم ضمن السندات المتاحة لك.</p> :
      <div className="mt-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            رقم البحث <bdi dir="ltr">{results.number}</bdi> · {shown.length} حركة
          </p>
          {materials.length > 1 && <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            الصنف
            <select value={materialFilter} onChange={event => setItemId(event.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 dark:border-slate-500 dark:bg-slate-900">
              <option value="">كل الأصناف</option>
              {materials.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>}
        </div>
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-600">
          <table className="w-full min-w-[790px] text-sm text-slate-900 dark:text-slate-100">
            <thead className="bg-slate-50 dark:bg-slate-700">
              <tr>{['تاريخ الحركة', 'نوع السند وحالته', 'الصنف والدبلك', 'تسلسل الأوراق', 'من', 'إلى', 'السند'].map(label => <th scope="col" key={label} className={head}>{label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {shown.map(entry => {
                const { dablak, voucher } = entry;
                const { from, to } = voucherLocations(voucher.voucher_type, entry);
                return <tr key={entry.id} className="hover:bg-slate-50 dark:hover:bg-slate-700/50">
                  <td className="p-3 whitespace-nowrap"><bdi dir="ltr">{entry.date}</bdi>
                    {voucher.approved_at && <span className="block text-xs text-slate-500 dark:text-slate-300">اعتمد {dateTime.format(new Date(voucher.approved_at))}</span>}
                    {voucher.cancelled_at && <span className="block text-xs text-red-700 dark:text-red-300">ألغي {dateTime.format(new Date(voucher.cancelled_at))}</span>}
                  </td>
                  <td className="p-3"><div className="flex flex-wrap items-center gap-1.5"><VoucherTypeBadge type={voucher.voucher_type} /><VoucherStatusBadge status={voucher.status} /></div></td>
                  <td className="p-3">{entry.items?.name ?? '—'}<bdi dir="ltr" className="block font-mono text-xs text-slate-500 dark:text-slate-300">{dablak.dablakNumber}</bdi></td>
                  <td className="p-3 whitespace-nowrap"><bdi dir="ltr">{dablak.serialFrom}</bdi> إلى <bdi dir="ltr">{dablak.serialTo}</bdi></td>
                  <td className="p-3">{from ?? '—'}</td>
                  <td className="p-3">{to ?? '—'}</td>
                  <td className="p-3">
                    <button type="button" aria-label={`عرض السند ${voucher.voucher_number}`} onClick={() => void onOpen(voucher.id)} className="flex items-center gap-1 whitespace-nowrap text-blue-700 hover:underline dark:text-blue-300">
                      <Eye className="size-4" /><bdi dir="ltr">{voucher.voucher_number}</bdi>
                    </button>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      </div>
    )}
  </section>;
}
