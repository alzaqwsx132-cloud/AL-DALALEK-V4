import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import {
  applyPrintSettings,
  closePrintDialog,
  confirmPrint,
  updatePrintSettings,
  usePrintState,
} from '@/lib/printSettings';

const optionBase = 'rounded-lg border px-3 py-2 text-sm font-bold transition-colors';
const optionActive = 'border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200';
const optionIdle = 'border-slate-300 text-slate-700 dark:border-slate-600 dark:text-slate-100';

/**
 * Shared print setup. The settings dialog opens from any print button and the
 * chosen options (A4 orientation, text size, repeated header and footer) are
 * applied right before the browser print window opens.
 */
export default function PrintPageChrome() {
  const { settings, open } = usePrintState();

  useEffect(() => {
    applyPrintSettings(settings);
  }, [settings]);

  useEffect(() => {
    const refresh = () => applyPrintSettings();
    window.addEventListener('beforeprint', refresh);
    return () => window.removeEventListener('beforeprint', refresh);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePrintDialog();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/50 p-4 print:hidden"
      dir="rtl"
      onClick={closePrintDialog}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="إعدادات الطباعة"
        className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">إعدادات الطباعة</h2>
          <button type="button" onClick={closePrintDialog} aria-label="إغلاق"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700">
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mb-2 text-sm font-bold">اتجاه الورقة</p>
        <div className="grid grid-cols-2 gap-2">
          {([['portrait', 'عمودي A4'], ['landscape', 'أفقي A4']] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={settings.orientation === value}
              onClick={() => updatePrintSettings({ orientation: value })}
              className={`${optionBase} ${settings.orientation === value ? optionActive : optionIdle}`}>
              {label}
            </button>
          ))}
        </div>

        <p className="mb-2 mt-4 text-sm font-bold">حجم خط الطباعة</p>
        <div className="grid grid-cols-3 gap-2">
          {([14, 16, 18] as const).map((size) => (
            <button key={size} type="button" aria-pressed={settings.fontSize === size}
              onClick={() => updatePrintSettings({ fontSize: size })}
              className={`${optionBase} ${settings.fontSize === size ? optionActive : optionIdle}`}>
              {size}px
            </button>
          ))}
        </div>

        <div className="mt-4 space-y-2 rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-600">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.header} onChange={(event) => updatePrintSettings({ header: event.target.checked })} />
            طباعة الترويسة (اسم النظام وتاريخ ووقت الطباعة بتوقيت بغداد)
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.footer} onChange={(event) => updatePrintSettings({ footer: event.target.checked })} />
            طباعة التذييل (AL-DALALEK ورقم الصفحة)
          </label>
          {settings.scope === 'voucher' && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={settings.voucherNotes} onChange={(event) => updatePrintSettings({ voucherNotes: event.target.checked })} />
              طباعة ملاحظات السند
            </label>
          )}
        </div>

        <p className="mt-3 text-xs text-slate-500 dark:text-slate-300">تُطبّق الإعدادات على السندات والجرد وجميع التقارير.</p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button type="button" onClick={closePrintDialog}
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 dark:border-slate-600 dark:text-slate-100">
            إلغاء
          </button>
          <button type="button" onClick={confirmPrint}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700">
            <Printer className="h-4 w-4" />
            تأكيد الطباعة
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
