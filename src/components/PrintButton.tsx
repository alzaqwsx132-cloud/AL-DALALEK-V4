import { Printer } from 'lucide-react';
import { openPrintDialog } from '@/lib/printSettings';

export default function PrintButton({ label = 'طباعة' }: { label?: string }) {
  return (
    <button
      type="button"
      onClick={() => openPrintDialog()}
      className="flex items-center gap-2 px-4 py-2.5 bg-white border border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium text-sm shadow-sm print:hidden dark:bg-slate-800 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-700"
    >
      <Printer className="w-4 h-4" />
      {label}
    </button>
  );
}
