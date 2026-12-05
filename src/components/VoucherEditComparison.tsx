import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { formatAuditTime } from '@/lib/auditTime';
import type { AuditLogEntry } from '@/lib/supabase';
import {
  describeLineFields,
  diffVoucherHeader,
  diffVoucherLines,
  EMPTY_VALUE,
  getSnapshotLines,
  summarizeVoucherEdit,
  type AuditNameLookups,
  type FieldChange,
  type LineChange,
} from '@/lib/voucherAudit';

type Props = {
  entry: AuditLogEntry;
  lookups: AuditNameLookups;
};

const lineBadge: Record<LineChange['kind'], { label: string; className: string }> = {
  added: { label: 'مادة مضافة', className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  removed: { label: 'مادة محذوفة', className: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  modified: { label: 'مادة معدلة', className: 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
};

const cellHead = 'px-3 py-2 text-right text-xs font-semibold text-gray-500 dark:text-slate-200';
const cellBase = 'px-3 py-2 text-sm align-top';
const beforeValue = 'text-red-700 dark:text-red-300 bg-red-50/70 dark:bg-red-900/20 line-through decoration-red-400';
const afterValue = 'text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-900/30 font-semibold';
const plainValue = 'text-gray-500 dark:text-slate-300';

function ChangeTable({ rows }: { rows: { label: string; before: string; after: string; changed?: boolean }[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-gray-100 dark:border-slate-600">
      <table className="w-full">
        <thead className="bg-gray-50 dark:bg-slate-700/70">
          <tr>
            <th className={cellHead}>الحقل</th>
            <th className={cellHead}>القيمة السابقة</th>
            <th className={cellHead}>القيمة الجديدة</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-700 bg-white dark:bg-slate-800">
          {rows.map((row) => (
            <tr key={row.label}>
              <td className={`${cellBase} font-medium text-gray-700 dark:text-slate-200 whitespace-nowrap`}>{row.label}</td>
              <td className={`${cellBase} ${row.changed === false ? plainValue : beforeValue}`}>{row.before}</td>
              <td className={`${cellBase} ${row.changed === false ? plainValue : afterValue}`}>{row.after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function toRows(changes: FieldChange[]) {
  return changes.map((change) => ({ ...change, changed: true }));
}

export default function VoucherEditComparison({ entry, lookups }: Props) {
  const [showFull, setShowFull] = useState(false);
  const before = entry.old_data ?? {};
  const after = entry.new_data ?? {};
  const summary = summarizeVoucherEdit(entry);
  const headerChanges = diffVoucherHeader(before, after, lookups);
  const lineChanges = diffVoucherLines(getSnapshotLines(before), getSnapshotLines(after), lookups);

  const infoItems = [
    { label: 'رقم السند', value: `${summary.voucherNumber} - ${summary.voucherTypeLabel}` },
    { label: 'المعدّل', value: summary.editorUsername ? `${summary.editorName} (${summary.editorUsername})` : summary.editorName },
    { label: 'تاريخ التعديل ووقته (بغداد)', value: <time dir="ltr" dateTime={entry.created_at}>{formatAuditTime(entry.created_at)}</time> },
    { label: 'حالة الاعتماد', value: summary.statusBefore === summary.statusAfter ? summary.statusAfter : `${summary.statusBefore} ← ${summary.statusAfter}` },
  ];

  return (
    <div dir="rtl" className="voucher-audit-comparison space-y-5 text-gray-800 dark:text-slate-100">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {infoItems.map((item) => (
          <div key={item.label} className="rounded-lg border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3">
            <p className="text-xs text-gray-500 dark:text-slate-300">{item.label}</p>
            <p className="mt-1 text-sm font-semibold text-gray-800 dark:text-slate-100">{item.value}</p>
          </div>
        ))}
      </div>

      <div className="rounded-lg border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3">
        <p className="text-xs text-gray-500 dark:text-slate-300">سبب التعديل</p>
        <p className="mt-1 text-sm text-gray-800 dark:text-slate-100">{summary.reason}</p>
      </div>

      <section className="space-y-2">
        <h4 className="text-sm font-bold text-gray-800 dark:text-slate-100">بيانات رأس السند المتغيرة</h4>
        {headerChanges.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-slate-300">لا توجد تغييرات في بيانات رأس السند</p>
        ) : (
          <ChangeTable rows={toRows(headerChanges)} />
        )}
      </section>

      <section className="space-y-3">
        <h4 className="text-sm font-bold text-gray-800 dark:text-slate-100">تغييرات المواد</h4>
        {lineChanges.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-slate-300">لا توجد تغييرات في المواد</p>
        ) : lineChanges.map((change, index) => (
          <div key={`${change.kind}-${index}`} className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${lineBadge[change.kind].className}`}>{lineBadge[change.kind].label}</span>
              <span className="text-sm font-semibold text-gray-800 dark:text-slate-100">{change.name}</span>
            </div>
            {change.kind === 'modified' && <ChangeTable rows={toRows(change.changes)} />}
            {change.kind === 'added' && (
              <ChangeTable rows={describeLineFields(change.after ?? {}, lookups).map((row) => ({ label: row.label, before: EMPTY_VALUE, after: row.value, changed: true }))} />
            )}
            {change.kind === 'removed' && (
              <ChangeTable rows={describeLineFields(change.before ?? {}, lookups).map((row) => ({ label: row.label, before: row.value, after: EMPTY_VALUE, changed: true }))} />
            )}
          </div>
        ))}
      </section>

      <div>
        <button
          type="button"
          onClick={() => setShowFull((value) => !value)}
          className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
        >
          {showFull ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          {showFull ? 'إخفاء التفاصيل الكاملة' : 'عرض التفاصيل الكاملة'}
        </button>
        {showFull && (
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <div>
              <p className="flex items-center gap-1 text-xs font-semibold text-gray-500 dark:text-slate-300 mb-2">القيمة السابقة الكاملة</p>
              <pre dir="ltr" className="text-xs whitespace-pre-wrap break-all rounded-lg p-3 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-600 text-gray-700 dark:text-slate-100">
                {JSON.stringify(entry.old_data, null, 2)}
              </pre>
            </div>
            <div>
              <p className="flex items-center gap-1 text-xs font-semibold text-gray-500 dark:text-slate-300 mb-2">القيمة الجديدة الكاملة</p>
              <pre dir="ltr" className="text-xs whitespace-pre-wrap break-all rounded-lg p-3 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-600 text-gray-700 dark:text-slate-100">
                {JSON.stringify(entry.new_data, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
