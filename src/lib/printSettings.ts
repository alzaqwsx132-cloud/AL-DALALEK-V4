import { useSyncExternalStore } from 'react';

export type PrintOrientation = 'portrait' | 'landscape';
export type PrintFontSize = 14 | 16 | 18;
export type PrintScope = 'page' | 'voucher';

export type PrintSettings = {
  orientation: PrintOrientation;
  fontSize: PrintFontSize;
  header: boolean;
  footer: boolean;
  voucherNotes: boolean;
  scope: PrintScope;
};

const STORAGE_KEY = 'dalalek-print-settings';
const SYSTEM_NAME = 'نظام إدارة الدبالك';

const DEFAULT_SETTINGS: PrintSettings = {
  orientation: 'landscape',
  fontSize: 16,
  header: true,
  footer: true,
  voucherNotes: true,
  scope: 'page',
};

function readStoredSettings(): PrintSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<PrintSettings>;
    const orientation: PrintOrientation = parsed.orientation === 'portrait' ? 'portrait' : 'landscape';
    const fontSize: PrintFontSize = parsed.fontSize === 14 || parsed.fontSize === 18 ? parsed.fontSize : 16;
    return {
      orientation,
      fontSize,
      header: parsed.header !== false,
      footer: parsed.footer !== false,
      voucherNotes: parsed.voucherNotes !== false,
      scope: 'page',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

type PrintState = { settings: PrintSettings; open: boolean };

let state: PrintState = { settings: readStoredSettings(), open: false };
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return state;
}

function formatPrintDate() {
  return new Intl.DateTimeFormat('ar-IQ-u-nu-latn', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Baghdad',
  }).format(new Date());
}

function cssString(value: string) {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
}

function buildPrintCss(settings: PrintSettings) {
  const stamp = `تاريخ ووقت الطباعة: ${formatPrintDate()}`;
  const topMargin = settings.header ? '22mm' : '10mm';
  const bottomMargin = settings.footer ? '15mm' : '10mm';
  const topLeft = settings.header
    ? `content: ${cssString(stamp)} !important;`
    : 'content: "" !important; border-bottom: 0 !important;';
  const topRight = settings.header
    ? `content: ${cssString(SYSTEM_NAME)} !important;`
    : 'content: "" !important; border-bottom: 0 !important;';
  const bottom = settings.footer
    ? `@bottom-left { content: "AL-DALALEK" !important; }
    @bottom-center { content: "صفحة " counter(page) " من " counter(pages) !important; }`
    : `@bottom-left { content: "" !important; }
    @bottom-center { content: "" !important; }`;
  return `@media print {
  @page {
    size: A4 ${settings.orientation};
    margin: ${topMargin} 10mm ${bottomMargin};
    @top-left { ${topLeft} }
    @top-right { ${topRight} }
    ${bottom}
  }
}`;
}

function ensureStyleElement() {
  let element = document.getElementById('dalalek-print-style') as HTMLStyleElement | null;
  if (!element) {
    element = document.createElement('style');
    element.id = 'dalalek-print-style';
    document.head.appendChild(element);
  }
  return element;
}

export function applyPrintSettings(settings: PrintSettings = state.settings) {
  ensureStyleElement().textContent = buildPrintCss(settings);
  document.documentElement.style.setProperty('--dalalek-print-font-size', `${settings.fontSize}px`);
}

export function usePrintState() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function openPrintDialog(scope: PrintScope = 'page') {
  state = { settings: { ...state.settings, scope }, open: true };
  emit();
}

export function closePrintDialog() {
  state = { settings: state.settings, open: false };
  emit();
}

export function updatePrintSettings(patch: Partial<PrintSettings>) {
  const settings = { ...state.settings, ...patch };
  state = { settings, open: state.open };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Settings still work for this session when storage is unavailable.
  }
  applyPrintSettings(settings);
  emit();
}

/** Apply the chosen settings, close the dialog, then open the browser print window. */
export function confirmPrint() {
  const settings = state.settings;
  applyPrintSettings(settings);
  state = { settings, open: false };
  emit();
  window.setTimeout(() => window.print(), 100);
}
