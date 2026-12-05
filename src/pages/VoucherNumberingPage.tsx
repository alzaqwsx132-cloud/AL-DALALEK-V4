import { useEffect, useState } from 'react';
import { useToast } from '@/components/Toast';
import { describeDatabaseError } from '@/lib/database';
import { supabase, type TransactionType } from '@/lib/supabase';
import { voucherTypeConfig } from '@/lib/voucherTypes';

type Sequence = { voucher_type: TransactionType; prefix: string; start_number: number; next_number: number };
type PreviewRow = { voucher_id: string; old_number: string; new_number: string };
const input = 'rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-700 p-2 text-sm';
const button = 'rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';

export default function VoucherNumberingPage() {
  const { show } = useToast();
  const [year, setYear] = useState(new Date().getFullYear().toString());
  const [settings, setSettings] = useState<Sequence[]>([]);
  const [preview, setPreview] = useState<{ type: TransactionType; rows: PreviewRow[] } | null>(null);
  const [backup, setBackup] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const validYear = /^\d{4}$/.test(year) && Number(year) >= 1900;

  const load = async () => {
    const { data, error } = await supabase.rpc('voucher_numbering_settings', { p_year: Number(year) });
    if (error) throw error;
    setSettings((data ?? []) as Sequence[]);
  };
  useEffect(() => {
    if (validYear) void load().catch(error => show(describeDatabaseError(error), 'error'));
  }, [year]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); }
    catch (error) { show(describeDatabaseError(error), 'error'); }
    finally { setBusy(false); }
  };

  const update = (type: TransactionType, values: Partial<Sequence>) => {
    setSettings(current => current.map(row => row.voucher_type === type ? { ...row, ...values } : row));
    setPreview(null);
  };

  return <section dir="rtl" className="space-y-4 text-slate-800 dark:text-slate-100">
    <h1 className="text-2xl font-bold">ترقيم السندات</h1>
    <label className="flex items-center gap-2">السنة<input className={input} value={year} inputMode="numeric" maxLength={4}
      onChange={event => { setYear(event.target.value); setPreview(null); setSettings([]); }} disabled={busy} /></label>
    {settings.map(row => <div key={row.voucher_type} className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4">
      <strong className="min-w-40 self-center">{voucherTypeConfig[row.voucher_type].label}</strong>
      <label className="grid gap-1">البادئة<input dir="ltr" className={input} value={row.prefix} maxLength={16} onChange={e => update(row.voucher_type, { prefix: e.target.value.toUpperCase() })} /></label>
      <label className="grid gap-1">بداية التسلسل<input className={input} type="number" min={1} max={999999999} step={1} value={row.start_number} onChange={e => update(row.voucher_type, { start_number: Number(e.target.value) })} /></label>
      <span className="self-center text-sm">التالي {row.next_number}</span>
      <button className={button} disabled={busy || !/^[A-Z0-9][A-Z0-9_-]{0,15}$/.test(row.prefix) || !Number.isInteger(row.start_number) || row.start_number < 1}
        onClick={() => void run(async () => {
          const { error } = await supabase.rpc('configure_voucher_numbering', {
            p_type: row.voucher_type, p_year: Number(year), p_prefix: row.prefix, p_start: row.start_number,
          });
          if (error) throw error;
          setPreview(null); await load(); show('تم حفظ إعداد الترقيم');
        })}>حفظ الإعداد</button>
      <button className={input} disabled={busy} onClick={() => void run(async () => {
        const { data, error } = await supabase.rpc('preview_voucher_renumbering', { p_type: row.voucher_type, p_year: Number(year) });
        if (error) throw error;
        setPreview({ type: row.voucher_type, rows: (data ?? []) as PreviewRow[] });
        setBackup(''); setConfirmed(false);
      })}>معاينة الترقيم التاريخي</button>
    </div>)}
    {preview && <div className="space-y-3 border border-amber-400 rounded-xl p-4">
      <h2 className="font-bold">معاينة الأرقام المحفوظة والمقترحة</h2>
      {preview.rows.length > 0 ? <>
        <div className="max-h-72 overflow-auto"><table className="w-full text-sm">
          <thead><tr><th className="text-right">الرقم الحالي</th><th className="text-right">الرقم المقترح</th></tr></thead>
          <tbody>{preview.rows.map(row => <tr key={row.voucher_id}><td dir="ltr" className="text-right py-1">{row.old_number}</td><td dir="ltr" className="text-right">{row.new_number}</td></tr>)}</tbody>
        </table></div>
        <label className="grid gap-1">مرجع النسخة الاحتياطية التي جرى اختبار استعادتها<input className={input} value={backup} onChange={e => setBackup(e.target.value)} /></label>
        <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> أؤكد تغيير الأرقام المعروضة في هذه المعاينة</label>
        <button className={button} disabled={busy || !confirmed || backup.trim().length < 5} onClick={() => void run(async () => {
          const { data, error } = await supabase.rpc('apply_voucher_renumbering', {
            p_type: preview.type, p_year: Number(year), p_preview: preview.rows, p_backup_reference: backup.trim(), p_confirm: confirmed,
          });
          if (error) throw error;
          show(`تم تحديث أرقام ${data} سند وتوثيقها`);
          setPreview(null);
          await load();
        })}>تأكيد إعادة الترقيم</button>
      </> : <p>لا توجد سندات لهذا النوع والسنة.</p>}
    </div>}
  </section>;
}
