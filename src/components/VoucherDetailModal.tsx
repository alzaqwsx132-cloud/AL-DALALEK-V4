import { useState, type ReactNode } from 'react';
import { describeDatabaseError, logAudit } from '@/lib/database';
import { approveVoucher, cancelVoucher } from '@/lib/vouchers';
import { voucherTypeConfig } from '@/lib/voucherTypes';
import type { Voucher } from '@/lib/supabase';
import { dablakFields, readDablakNotes } from '@/lib/dablak';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import Modal from '@/components/Modal';
import { VoucherStatusBadge, VoucherTypeBadge } from '@/components/VoucherBadges';
import { CheckCircle2, FileText, Layers, Pencil, Printer, Settings2, XCircle, X } from 'lucide-react';

type Props = {
  voucher: Voucher;
  onClose: () => void;
  onChanged: () => void;
  onEdit: () => void;
};

const inputClass = 'w-full px-3 py-2 border border-blue-200 dark:border-slate-500 rounded-lg text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-300';
const btn = 'flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold disabled:opacity-50';

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('ar-IQ', { dateStyle: 'medium', timeStyle: 'short' });
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="rounded-lg border border-blue-100 dark:border-slate-600 bg-slate-50/60 dark:bg-slate-800 px-3 py-2.5">
    <dt className="text-xs font-semibold text-slate-500 dark:text-slate-300">{label}</dt>
    <dd className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1">{children}</dd>
  </div>;
}

export default function VoucherDetailModal({ voucher, onClose, onChanged, onEdit }: Props) {
  const { user, hasPermission, hasTransactionTypePermission } = useAuth();
  const { show } = useToast();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [printOptions, setPrintOptions] = useState(false);
  const [printOrientation, setPrintOrientation] = useState<'portrait'|'landscape'>('landscape');
  const [printNotes, setPrintNotes] = useState(true);
  const [printHeader, setPrintHeader] = useState(true);

  const canView = voucher.inventory_count_id ? hasPermission('balances', 'view') : hasTransactionTypePermission(voucher.voucher_type, 'view');
  const canApprove = canView && voucher.status === 'draft' && hasPermission('transactions', 'approve');
  const canCancel = !voucher.inventory_count_id && user?.role === 'admin' && voucher.status !== 'cancelled' && hasPermission('transactions', 'cancel');
  const canEdit = hasTransactionTypePermission(voucher.voucher_type, 'edit') && !voucher.inventory_count_id && voucher.status !== 'cancelled' && hasPermission('transactions', 'edit') && (voucher.status === 'draft' || hasPermission('transactions', 'edit_approved'));
  const typeLabel = voucher.inventory_count_id ? 'تسوية جرد' : voucherTypeConfig[voucher.voucher_type].label;
  const canPrint = voucher.inventory_count_id ? hasPermission('balances', 'print') : hasTransactionTypePermission(voucher.voucher_type, 'print');

  const handleApprove = async () => {
    if (!canApprove) return;
    if (!user) { show('انتهت جلسة تسجيل الدخول', 'error'); return; }
    setBusy(true);
    try {
      await approveVoucher(user.id, voucher.id);
      await logAudit('approve', 'transactions', `اعتماد سند ${voucher.voucher_number}`, user.username, voucher.id);
      show('تم اعتماد السند وتحديث الأرصدة');
      onChanged();
    } catch (error: unknown) {
      show(describeDatabaseError(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!canCancel) return;
    const trimmed = reason.trim();
    if (!trimmed) { show('اكتب سبب الإلغاء', 'error'); return; }
    if (!user) { show('انتهت جلسة تسجيل الدخول', 'error'); return; }
    setBusy(true);
    try {
      await cancelVoucher(user.id, voucher.id, trimmed);
      await logAudit('cancel', 'transactions', `إلغاء سند ${voucher.voucher_number}`, user.username, voucher.id);
      show('تم إلغاء السند');
      onChanged();
    } catch (error: unknown) {
      show(describeDatabaseError(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const footer = cancelling ? <div className="w-full flex items-center justify-between gap-3">
    <button type="button" onClick={() => setCancelling(false)} disabled={busy} className={`${btn} border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-white`}>رجوع</button>
    <button type="button" onClick={handleCancel} disabled={busy} className={`${btn} bg-red-600 text-white`}><XCircle className="w-4 h-4"/>تأكيد الإلغاء</button>
  </div> : <div className="w-full flex flex-wrap items-center justify-between gap-3">
    <button type="button" onClick={onClose} className={`${btn} border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100`}><X className="w-4 h-4"/>إغلاق</button>
    <div className="flex flex-wrap gap-2 items-center">
      {canPrint && <>
        <button type="button" onClick={() => setPrintOptions((v) => !v)} className={`${btn} border border-blue-200 dark:border-slate-600 text-blue-700 dark:text-blue-200`}><Settings2 className="w-4 h-4"/>إعدادات الطباعة</button>
        <button type="button" onClick={() => window.print()} className={`${btn} bg-blue-600 hover:bg-blue-700 text-white`}><Printer className="w-4 h-4"/>طباعة</button>
      </>}
      {canEdit && <button type="button" disabled={busy} onClick={onEdit} className={`${btn} bg-amber-50 text-amber-800 border border-amber-200 dark:bg-slate-700 dark:text-amber-200 dark:border-amber-800`}><Pencil className="w-4 h-4"/>تعديل السند</button>}
      {canCancel && <button type="button" disabled={busy} onClick={() => setCancelling(true)} className={`${btn} bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300`}>إلغاء السند</button>}
      {canApprove && <button type="button" disabled={busy} onClick={handleApprove} className={`${btn} bg-green-700 text-white`}><CheckCircle2 className="w-4 h-4"/>{busy ? 'جاري الاعتماد...' : 'اعتماد السند'}</button>}
    </div>
  </div>;

  if (!canView) return null;
  const rows = voucher.lines.map(line => ({ line, ...readDablakNotes(line.notes) }));
  const hasDablak = rows.some(row => row.dablak !== null);
  const columnLabels = ['#', 'رقم المادة', 'اسم المادة', 'المستودع', 'الكمية', 'الوحدة',
    ...(hasDablak ? dablakFields.map(field => field.label) : []), 'الملاحظات'];

  return <Modal open wide variant="voucher" onClose={onClose} title={`إدارة السندات — عرض سند ${voucher.voucher_number}`} footer={footer}>
    {canPrint && <style>{`@media print { @page { size: A4 ${printOrientation}; margin: 14mm 10mm 13mm; } }`}</style>}
    <div className={`voucher-v3-detail-view space-y-4 text-slate-900 dark:text-slate-100 ${canPrint ? 'voucher-v3-print' : 'print:hidden'}`} dir="rtl" data-voucher-type={voucher.voucher_type}>
      {printOptions && canPrint && <div className="voucher-v3-print-options flex flex-wrap gap-4 p-3 bg-blue-50 dark:bg-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm">
        <label>اتجاه الورقة <select value={printOrientation} onChange={(e) => setPrintOrientation(e.target.value as 'portrait'|'landscape')} className={inputClass}><option value="landscape">أفقي A4</option><option value="portrait">عمودي A4</option></select></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={printNotes} onChange={(e) => setPrintNotes(e.target.checked)}/>طباعة الملاحظات</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={printHeader} onChange={(e) => setPrintHeader(e.target.checked)}/>طباعة الترويسة</label>
        <div className="self-end text-xs space-y-1"><p>حجم خط العناوين 16، التفاصيل 14</p><p>الترويسة: اسم النظام وتاريخ ووقت الطباعة بتوقيت بغداد.</p><p>التذييل: اسم AL-DALALEK ورقم الصفحة من إجمالي الصفحات.</p></div>
      </div>}
      <div className={printHeader ? '' : 'voucher-v3-no-print-header'}>
        <h3 className="hidden print:block font-bold mb-2">{typeLabel} — {voucher.voucher_number}</h3>
        <div className="flex flex-wrap items-center gap-2 mb-3"><VoucherTypeBadge type={voucher.voucher_type}/><VoucherStatusBadge status={voucher.status}/><span className="text-sm text-blue-800 dark:text-blue-200 font-bold">{typeLabel}</span></div>
        <dl className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          <Field label="رقم السند"><span dir="ltr">{voucher.voucher_number}</span></Field>
          <Field label="التاريخ">{voucher.voucher_date}</Field>
          <Field label="حالة السند">{voucher.status === 'approved' ? 'معتمد' : voucher.status === 'draft' ? 'مسودة' : 'ملغى'}</Field>
          <Field label="نوع الحركة">{typeLabel}</Field>
          <Field label="المستودع">{voucher.warehouses?.name ?? '—'}</Field>
          <Field label="المستودع المستلم">{voucher.to_warehouses?.name ?? '—'}</Field>
          <Field label="القسم">{voucher.departments?.name ?? '—'}</Field>
          <Field label="القسم المستلم">{voucher.to_departments?.name ?? '—'}</Field>
          <Field label="تاريخ الإنشاء">{formatDateTime(voucher.created_at)}</Field>
          <Field label="تاريخ الاعتماد">{formatDateTime(voucher.approved_at)}</Field>
        </dl>
      </div>
      {voucher.status === 'cancelled' && <div className="p-3 text-sm bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200 rounded-lg border border-red-200 dark:border-red-900"><strong>سبب الإلغاء:</strong> {voucher.cancel_reason ?? '—'} ({formatDateTime(voucher.cancelled_at)})</div>}
      <div className="rounded-xl border border-blue-200 dark:border-slate-600 overflow-x-auto">
        <table className={`w-full ${hasDablak ? 'min-w-[960px]' : 'min-w-[760px]'} text-sm text-right text-slate-900 dark:text-slate-100`} data-voucher-type={voucher.voucher_type}>
          <thead><tr className="bg-blue-100 dark:bg-slate-700 text-slate-900 dark:text-white">
            {columnLabels.map((label) => <th key={label} className="p-3 border-l border-blue-200 dark:border-slate-500 font-semibold">{label}</th>)}
          </tr></thead>
          <tbody>{rows.map(({ line, notes, dablak }) => <tr key={line.id} className="odd:bg-white even:bg-blue-50/60 dark:odd:bg-slate-900 dark:even:bg-slate-800 border-t border-blue-100 dark:border-slate-700">
            <td className="p-3">{line.line_no}</td><td className="p-3 font-mono text-xs" dir="ltr">{line.items?.code ?? '—'}</td>
            <td className="p-3 font-bold">{line.items?.name ?? '—'}</td>
            <td className="p-3">{voucher.warehouses?.name ?? (voucher.voucher_type === 'transfer_dept' ? 'رصيد القسم' : '—')}</td>
            <td className="p-3 font-bold">{voucher.inventory_count_id ? (line.transaction_type === 'issue' ? '−' : '+') : ''}{Number(line.quantity)}</td><td className="p-3">{line.items?.unit ?? '—'}</td>
            {hasDablak && dablakFields.map(({ key }) => <td key={key} className="p-3 text-center"><bdi dir="ltr">{dablak?.[key] ?? '—'}</bdi></td>)}
            <td className="p-3 whitespace-pre-wrap">{notes ?? '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="p-3 border border-blue-100 dark:border-slate-600 dark:bg-slate-800 rounded-lg"><h3 className="font-bold flex items-center gap-2"><Layers className="w-4 h-4 text-blue-600 dark:text-blue-300"/>ملخص الحركة</h3>
          <p className="mt-2 text-sm">عدد المواد: <strong>{voucher.lines.length}</strong></p><p className="text-xs text-slate-500 dark:text-slate-300">الكميات تُعرض بوحدة كل مادة، ولا تُجمع كميات مواد مختلفة.</p>
        </div>
        <div className={`p-3 border border-blue-100 dark:border-slate-600 dark:bg-slate-800 rounded-lg ${printNotes ? '' : 'print:hidden'}`}><h3 className="font-bold flex items-center gap-2"><FileText className="w-4 h-4 text-blue-600 dark:text-blue-300"/>ملاحظات السند</h3><p className="mt-2 text-sm whitespace-pre-wrap">{voucher.notes || '—'}</p></div>
      </div>
      {cancelling && <div className="voucher-v3-print-options"><label className="field-label">سبب الإلغاء</label><textarea rows={2} className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="اكتب سبب الإلغاء (مطلوب)"/></div>}
    </div>
  </Modal>;
}
