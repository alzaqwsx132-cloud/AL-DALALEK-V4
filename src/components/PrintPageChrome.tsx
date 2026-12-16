import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type PrintOrientation = 'portrait' | 'landscape';
type PrintFontSize = 14 | 16 | 18;

const SYSTEM_NAME = 'نظام إدارة الدبالك';

function formatPrintDate() {
  return new Intl.DateTimeFormat('ar-IQ', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Baghdad',
  }).format(new Date());
}

function cssString(value: string) {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
}

function buildPrintCss(orientation: PrintOrientation) {
  const stamp = `تاريخ ووقت الطباعة: ${formatPrintDate()}`;
  return `@media print {
    @page {
      size: A4 ${orientation};
      @top-left { content: ${cssString(stamp)} !important; }
      @top-right { content: ${cssString(SYSTEM_NAME)} !important; }
    }
  }`;
}

function readOrientation(): PrintOrientation {
  try {
    return localStorage.getItem('dalalek-print-orientation') === 'portrait' ? 'portrait' : 'landscape';
  } catch {
    return 'landscape';
  }
}

function readFontSize(): PrintFontSize {
  try {
    const value = Number(localStorage.getItem('dalalek-print-font-size'));
    return value === 14 || value === 18 ? value : 16;
  } catch {
    return 16;
  }
}

/**
 * Shared print controls for every page: A4 orientation and readable text size.
 * The repeated header and footer are CSS @page margin boxes, so they repeat on
 * every printed page inside the page margins and never overlap the content.
 * The timestamp is refreshed right before printing (Baghdad time).
 */
export default function PrintPageChrome() {
  const styleRef = useRef<HTMLStyleElement>(null);
  const [orientation, setOrientation] = useState<PrintOrientation>(readOrientation);
  const [fontSize, setFontSize] = useState<PrintFontSize>(readFontSize);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    const updateHeader = () => {
      if (styleRef.current) styleRef.current.textContent = buildPrintCss(orientation);
    };
    updateHeader();
    window.addEventListener('beforeprint', updateHeader);
    return () => window.removeEventListener('beforeprint', updateHeader);
  }, [orientation]);

  useEffect(() => {
    document.documentElement.style.setProperty('--dalalek-print-font-size', `${fontSize}px`);
    try {
      localStorage.setItem('dalalek-print-font-size', String(fontSize));
    } catch {
      // Printing settings still work for this session when storage is unavailable.
    }
  }, [fontSize]);

  useEffect(() => {
    try {
      localStorage.setItem('dalalek-print-orientation', orientation);
    } catch {
      // Printing settings still work for this session when storage is unavailable.
    }
  }, [orientation]);

  return createPortal(
    <>
      <style ref={styleRef} />
      <div className="dalalek-print-settings print:hidden" dir="rtl">
        {settingsOpen && (
          <section className="absolute bottom-full left-0 mb-2 w-64 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xl dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            <p className="mb-2 text-sm font-bold">اتجاه الورقة</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" aria-pressed={orientation === 'portrait'} onClick={() => setOrientation('portrait')}
                className={`rounded-lg border px-3 py-2 text-sm font-bold ${orientation === 'portrait' ? 'border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200' : 'border-slate-300 dark:border-slate-600'}`}>
                عمودي A4
              </button>
              <button type="button" aria-pressed={orientation === 'landscape'} onClick={() => setOrientation('landscape')}
                className={`rounded-lg border px-3 py-2 text-sm font-bold ${orientation === 'landscape' ? 'border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200' : 'border-slate-300 dark:border-slate-600'}`}>
                أفقي A4
              </button>
            </div>
            <p className="mb-2 mt-4 text-sm font-bold">حجم خط الطباعة</p>
            <div className="grid grid-cols-3 gap-2">
              {([14, 16, 18] as const).map((size) => (
                <button key={size} type="button" aria-pressed={fontSize === size} onClick={() => setFontSize(size)}
                  className={`rounded-lg border px-2 py-2 text-sm font-bold ${fontSize === size ? 'border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200' : 'border-slate-300 dark:border-slate-600'}`}>
                  {size}px
                </button>
              ))}
            </div>
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-300">تُطبّق الإعدادات على السندات والجرد وجميع التقارير.</p>
          </section>
        )}
        <button type="button" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}
          className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-800 shadow-lg hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700">
          {settingsOpen ? 'إغلاق إعدادات الطباعة' : 'إعدادات الطباعة'}
        </button>
      </div>
    </>,
    document.body,
  );
}
