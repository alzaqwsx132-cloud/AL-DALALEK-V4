import { useEffect, useState } from 'react';
import { ArrowRight, Printer, TrendingUp, TrendingDown } from 'lucide-react';
import { openPrintDialog } from '@/lib/printSettings';
import { fetchDepartmentStatement, fetchDepartments } from '@/lib/database';
import type { DepartmentStatement, Department, TransactionType } from '@/lib/supabase';
import { transactionTypes, voucherTypeConfig } from '@/lib/voucherTypes';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';

// The shared dark-mode print stylesheet resets text to black.
const statementPrintTypeColor: Record<TransactionType, string> = {
  receipt: 'dark:print:!text-emerald-700',
  issue: 'dark:print:!text-red-700',
  return: 'dark:print:!text-blue-700',
  transfer_wh: 'dark:print:!text-orange-700',
  transfer_dept: 'dark:print:!text-violet-700',
};

export default function DepartmentStatementPage({
  departmentId,
  departmentName,
  onBack,
  onOpenVoucher,
}: {
  departmentId: string;
  departmentName: string;
  onBack: () => void;
  onOpenVoucher: (voucherId: string) => void;
}) {
  const { show } = useToast();
  const { hasPermission, hasTransactionTypePermission } = useAuth();
  const viewTypes = transactionTypes.filter(type => hasTransactionTypePermission(type, 'view')).join(',');
  const [statements, setStatements] = useState<DepartmentStatement[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [selectedDept, setSelectedDept] = useState(departmentId);
  const [selectedName, setSelectedName] = useState(departmentName);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const deps = await fetchDepartments();
        setDepartments(deps);
      } catch {
        // ignore
      }
    })();
  }, []);

  useEffect(() => {
    (async () => {
      if (!selectedDept) return;
      try {
        setLoading(true);
        const data = await fetchDepartmentStatement(selectedDept, viewTypes ? viewTypes.split(',') as typeof transactionTypes : []);
        setStatements(data);
      } catch {
        show('فشل تحميل كشف الحساب', 'error');
      } finally {
        setLoading(false);
      }
    })();
  }, [selectedDept, viewTypes]);

  const handleDeptChange = (id: string) => {
    const dept = departments.find((d) => d.id === id);
    if (dept) {
      setSelectedDept(id);
      setSelectedName(dept.name);
    }
  };

  const totalIssued = statements.filter((s) => s.transaction_type === 'issue').reduce((sum, s) => sum + s.quantity, 0);
  const totalReturned = statements.filter((s) => s.transaction_type === 'return').reduce((sum, s) => sum + s.quantity, 0);
  const transferIn = statements.filter((s) => s.transaction_type === 'transfer_dept' && s.direction === 'in').reduce((sum, s) => sum + s.quantity, 0);
  const transferOut = statements.filter((s) => s.transaction_type === 'transfer_dept' && s.direction === 'out').reduce((sum, s) => sum + s.quantity, 0);
  const netBalance = totalIssued - totalReturned + transferIn - transferOut;

  return (
    <div className="space-y-6">
      {/* Header — non-printable controls */}
      <div className="flex items-center justify-between flex-wrap gap-4 print:hidden">
        <div className="flex items-center gap-3">
          <button onClick={onBack} className="p-2 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors dark:text-slate-300 dark:hover:text-slate-100 dark:hover:bg-slate-700">
            <ArrowRight className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-2xl font-bold text-gray-800 dark:text-slate-100">كشف حساب قسم</h1>
            <p className="text-gray-500 dark:text-slate-400 text-sm mt-1">حركة الأصناف للقسم</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={selectedDept}
            onChange={(e) => handleDeptChange(e.target.value)}
            className="px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-400 text-sm bg-white dark:bg-slate-700 dark:text-slate-100"
          >
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
          {hasPermission('departments','print') && <button
            onClick={() => openPrintDialog()}
            className="flex items-center gap-2 px-4 py-2.5 bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-600 transition-colors font-medium text-sm shadow-sm"
          >
            <Printer className="w-4 h-4" />
            طباعة
          </button>}
        </div>
      </div>

      {/* Printable area */}
      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 overflow-hidden print:border-0">
        {/* Print header */}
        <div className="px-6 py-5 border-b border-gray-100 dark:border-slate-700 print:border-b-2 print:border-gray-300">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-gray-800 dark:text-slate-100">كشف حساب قسم: {selectedName}</h2>
              <p className="text-sm text-gray-500 dark:text-slate-400 mt-1">تاريخ التقرير: {new Date().toLocaleDateString('ar-EG-u-nu-latn')}</p>
            </div>
            <div className="text-left">
              <p className="text-sm font-medium text-gray-600 dark:text-slate-300">نظام إدارة المستودع</p>
              <p className="text-xs text-gray-400 dark:text-slate-300">إدارة المخزون</p>
            </div>
          </div>
        </div>

        {/* Summary cards */}
        <div className="grid grid-cols-3 gap-4 p-6 print:grid-cols-3">
          <div className="bg-emerald-50 rounded-lg p-4 text-center dark:bg-emerald-950/40">
            <div className="flex items-center justify-center mb-2">
              <TrendingUp className="w-5 h-5 text-emerald-600 dark:text-emerald-300" />
            </div>
            <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-300">{totalIssued.toLocaleString('ar-u-nu-latn')}</p>
            <p className="text-xs text-emerald-600 mt-1 dark:text-emerald-300">إجمالي المصروف</p>
          </div>
          <div className="bg-blue-50 rounded-lg p-4 text-center dark:bg-blue-950/40">
            <div className="flex items-center justify-center mb-2">
              <TrendingDown className="w-5 h-5 text-blue-600 dark:text-blue-300" />
            </div>
            <p className="text-2xl font-bold text-blue-700 dark:text-blue-300">{totalReturned.toLocaleString('ar-u-nu-latn')}</p>
            <p className="text-xs text-blue-600 mt-1 dark:text-blue-300">إجمالي المسترجع</p>
          </div>
          <div className="bg-slate-50 rounded-lg p-4 text-center dark:bg-slate-800">
            <p className="text-2xl font-bold text-slate-700 dark:text-slate-100">{netBalance.toLocaleString('ar-u-nu-latn')}</p>
            <p className="text-xs text-slate-600 mt-1 dark:text-slate-300">الرصيد الحالي</p>
          </div>
        </div>

        {/* Statement table */}
        <div className="px-6 pb-6">
          {loading ? (
            <div className="py-12 text-center text-gray-400 dark:text-slate-300">
              <p className="text-sm">جاري التحميل...</p>
            </div>
          ) : statements.length === 0 ? (
            <div className="py-12 text-center text-gray-400 dark:text-slate-300">
              <p className="text-sm">لا توجد حركات لهذا القسم</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100 print:border-b-2 print:border-gray-300 dark:bg-slate-800 dark:border-slate-700">
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">#</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">رقم السند</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">التاريخ</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">النوع</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">الصنف</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">المستودع</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">الكمية</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">الرصيد</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase dark:text-slate-300">ملاحظات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50 print:divide-gray-200 dark:divide-slate-700">
                  {statements.map((s, idx) => (
                    <tr key={s.id} className="table-row transition-colors">
                      <td className="px-4 py-3 text-sm text-gray-400 dark:text-slate-300">{idx + 1}</td>
                      <td className="px-4 py-3 text-xs text-gray-500 font-mono dark:text-slate-300">{s.voucher_id
                        ? <button type="button" title="فتح السند" className="font-mono text-blue-700 underline dark:text-blue-300 print:no-underline" onClick={() => onOpenVoucher(s.voucher_id!)}>{s.transaction_number}</button>
                        : s.transaction_number}</td>
                      <td className="px-4 py-3 text-sm text-gray-600 dark:text-slate-300">{s.date}</td>
                      <td className="px-4 py-3">
                        <span className={`text-xs font-semibold ${voucherTypeConfig[s.transaction_type]?.color ?? ''} ${statementPrintTypeColor[s.transaction_type] ?? ''}`}>
                          {voucherTypeConfig[s.transaction_type]?.label ?? s.transaction_type}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-gray-800 dark:text-slate-100">{s.item_name}</td>
                      <td className="px-4 py-3 text-sm text-gray-600 dark:text-slate-300">{s.warehouse_name}</td>
                      <td className="px-4 py-3 text-sm text-gray-700 font-medium dark:text-slate-100">{s.quantity} {s.item_unit}</td>
                      <td className="px-4 py-3 text-sm font-bold text-gray-800 dark:text-slate-100">{s.balance_after.toLocaleString('ar-u-nu-latn')} {s.item_unit}</td>
                      <td className="px-4 py-3 text-xs text-gray-400 max-w-[220px] whitespace-pre-wrap [overflow-wrap:anywhere] dark:text-slate-300">{s.notes ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Print footer */}
        <div className="px-6 py-4 border-t border-gray-100 dark:border-slate-700 print:border-t-2 print:border-gray-300 print:flex print:justify-between">
          <p className="text-xs text-gray-400 dark:text-slate-300">تم إنشاء هذا التقرير بواسطة نظام إدارة المستودع</p>
        </div>
      </div>
    </div>
  );
}
