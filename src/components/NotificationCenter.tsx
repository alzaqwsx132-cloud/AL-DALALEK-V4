import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bell, BellRing, X, XCircle } from 'lucide-react';
import { fetchLowStockAlerts, STOCK_CHANGED_EVENT } from '@/lib/stock';
import type { LowStockAlert } from '@/lib/supabase';

const ERROR_EVENT = 'dalalek-operation-error';
type ErrorNotice = { id: string; message: string; time: number; read: boolean };
type DeviceStatus = 'unsupported' | NotificationPermission;
const stockKey = (a: LowStockAlert) => a.item_id + '|' + a.warehouse_id;
const supported = () => typeof Notification !== 'undefined' && window.isSecureContext;
const deviceStatus = (): DeviceStatus => supported() ? Notification.permission : 'unsupported';

async function sendDeviceNotice(body: string, tag: string) {
  if (!supported() || Notification.permission !== 'granted') return false;
  const title = 'إدارة الدبالك';
  const options: NotificationOptions = { body, tag, lang: 'ar-IQ-u-nu-latn', dir: 'rtl' };
  if ('serviceWorker' in navigator) {
    try {
      const base = new URL(import.meta.env.BASE_URL, window.location.origin);
      const url = new URL('notifications/sw.js', base);
      const reg = await navigator.serviceWorker.register(url, { scope: new URL('./', url).pathname });
      if (!reg.active) {
        const worker = reg.installing ?? reg.waiting;
        if (worker && worker.state !== 'activated') {
          await new Promise<void>(resolve => {
            const timer = window.setTimeout(finish, 3500);
            function finish() { window.clearTimeout(timer); worker!.removeEventListener('statechange', check); resolve(); }
            function check() { if (worker!.state === 'activated' || worker!.state === 'redundant') finish(); }
            worker.addEventListener('statechange', check);
            check();
          });
        }
      }
      if (reg.active) { await reg.showNotification(title, options); return true; }
    } catch { /* Browser notifications may be restricted in a preview frame. */ }
  }
  try { new Notification(title, options); return true; } catch { return false; }
}

export default function NotificationCenter({ canSeeStock, onStockCount, onOpenBalances }: {
  canSeeStock: boolean;
  onStockCount: (n: number) => void;
  onOpenBalances: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [stock, setStock] = useState<LowStockAlert[]>([]);
  const [errors, setErrors] = useState<ErrorNotice[]>([]);
  const [lastChecked, setLastChecked] = useState<number | null>(null);
  const [stockFailed, setStockFailed] = useState(false);
  const [permission, setPermission] = useState<DeviceStatus>(deviceStatus);
  const [deviceMessage, setDeviceMessage] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [deviceEnabled, setDeviceEnabled] = useState(false);
  const deviceEnabledRef = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const seenStock = useRef(new Map<string, LowStockAlert['kind']>());
  const errorTimes = useRef(new Map<string, number>());
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; deviceEnabledRef.current = false; }; }, []);

  const addError = useCallback((message: string) => {
    const clean = message.trim().slice(0, 300);
    if (!clean) return;
    const now = Date.now();
    for (const [key, time] of errorTimes.current) if (now - time >= 60000) errorTimes.current.delete(key);
    if (errorTimes.current.has(clean)) return;
    errorTimes.current.set(clean, now);
    setErrors(prev => [{ id: crypto.randomUUID(), message: clean, time: now, read: false }, ...prev].slice(0, 50));
    if (deviceEnabledRef.current) void sendDeviceNotice('حدث خطأ أثناء العمل. افتح مركز الإشعارات لمراجعة التفاصيل.', 'dalalek-error');
  }, []);

  useEffect(() => {
    const onOperationError = (event: Event) => {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof detail === 'string') addError(detail);
    };
    const onRuntimeError = () => addError('حدث خطأ غير متوقع في التطبيق. أعد المحاولة أو تواصل مع مدير النظام.');
    window.addEventListener(ERROR_EVENT, onOperationError);
    window.addEventListener('error', onRuntimeError);
    window.addEventListener('unhandledrejection', onRuntimeError);
    return () => {
      window.removeEventListener(ERROR_EVENT, onOperationError);
      window.removeEventListener('error', onRuntimeError);
      window.removeEventListener('unhandledrejection', onRuntimeError);
    };
  }, [addError]);

  useEffect(() => {
    if (!canSeeStock) {
      setStock([]); setStockFailed(false); setLastChecked(null);
      seenStock.current.clear(); onStockCount(0); return;
    }
    let active = true, busy = false, failed = false;
    async function load() {
      if (!active || busy) return;
      busy = true;
      try {
        const rows = await fetchLowStockAlerts();
        if (!active) return;
        const next = new Map(rows.map(a => [stockKey(a), a.kind]));
        const changed = rows.filter(a => seenStock.current.get(stockKey(a)) !== a.kind);
        seenStock.current = next;
        setStock(rows); onStockCount(rows.length); setLastChecked(Date.now());
        setStockFailed(false); failed = false;
        if (changed.length && deviceEnabledRef.current) {
          const empty = changed.filter(a => a.kind === 'out_of_stock').length;
          void sendDeviceNotice(empty
            ? 'تنبيه: نفاد مخزون في ' + empty + ' من حالات المخزون. راجع التطبيق.'
            : 'تنبيه: انخفاض المخزون في ' + changed.length + ' من الحالات. راجع التطبيق.', 'dalalek-stock');
        }
      } catch {
        if (!active) return;
        setStockFailed(true);
        if (!failed) addError('تعذّر تحديث إشعارات المخزون. آخر البيانات المعروضة قد تكون قديمة.');
        failed = true;
      } finally { busy = false; }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    const timer = window.setInterval(load, 30000);
    window.addEventListener(STOCK_CHANGED_EVENT, load);
    window.addEventListener('online', load);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false; window.clearInterval(timer);
      window.removeEventListener(STOCK_CHANGED_EVENT, load);
      window.removeEventListener('online', load);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [canSeeStock, onStockCount, addError]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const outside = (e: PointerEvent) => { if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', outside);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', outside); };
  }, [open]);

  const enableDevice = async () => {
    if (!supported()) { setDeviceMessage('هذا المتصفح أو هذه المعاينة لا تدعم إشعارات الجهاز.'); return; }
    setRequesting(true);
    try {
      const result = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (!alive.current) return;
      setPermission(result);
      if (result === 'granted') {
        const sent = await sendDeviceNotice('تم اختبار إشعارات الجهاز. تبقى التنبيهات متاحة داخل التطبيق أيضًا.', 'dalalek-test');
        if (!alive.current) return;
        deviceEnabledRef.current = sent; setDeviceEnabled(sent);
        setDeviceMessage(sent ? 'تم إرسال إشعار تجريبي. الإشعارات تعمل خلال هذه الجلسة ما دامت الصفحة تعمل.' : 'تعذّر عرض إشعار الجهاز هنا. استخدم رابط التطبيق المباشر.');
      } else setDeviceMessage('لم يتم السماح بالإشعارات. يمكنك تغيير الإذن من إعدادات الموقع.');
    } catch { if (alive.current) setDeviceMessage('تعذّر تفعيل إشعارات الجهاز. افتح التطبيق مباشرة عبر HTTPS.'); }
    finally { if (alive.current) setRequesting(false); }
  };
  const unread = errors.filter(e => !e.read).length;
  const count = (canSeeStock ? stock.length : 0) + unread;
  const dateLabel = (time: number) => new Date(time).toLocaleString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' });

  return (
    <div ref={root} className="relative shrink-0 print:hidden" dir="rtl">
      <button type="button" title="الإشعارات" aria-label={count ? 'الإشعارات: ' + count : 'الإشعارات'} aria-expanded={open} aria-controls="dalalek-notifications" onClick={() => setOpen(v => !v)} className="relative p-2 rounded-lg text-slate-600 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700">
        <Bell className="w-5 h-5" />
        {count > 0 && <span className="absolute -top-1 -left-1 min-w-5 h-5 px-1 flex items-center justify-center text-[10px] font-bold bg-red-600 text-white rounded-full">{count > 99 ? '+99' : count}</span>}
      </button>
      {open && <section id="dalalek-notifications" aria-label="مركز الإشعارات" className="fixed top-16 left-2 right-2 sm:absolute sm:top-12 sm:right-auto sm:left-0 sm:w-96 z-40 rounded-xl border border-slate-200 dark:border-slate-600 shadow-xl bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 max-h-[75dvh] flex flex-col">
        <div className="p-3 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
          <h2 className="font-bold flex items-center gap-2"><BellRing className="w-4 h-4" /> مركز الإشعارات</h2>
          <button type="button" aria-label="إغلاق الإشعارات" onClick={() => setOpen(false)} className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-700"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-700 space-y-1">
          {deviceEnabled ? <button type="button" onClick={() => { deviceEnabledRef.current = false; setDeviceEnabled(false); setDeviceMessage('تم إيقاف إشعارات الجهاز لهذه الجلسة.'); }} className="text-sm text-slate-600 dark:text-slate-300 underline">إيقاف إشعارات الجهاز</button>
            : <button type="button" disabled={requesting || permission === 'denied' || permission === 'unsupported'} onClick={() => void enableDevice()} className="rounded-md bg-blue-600 text-white px-3 py-2 text-xs font-bold disabled:opacity-50">{requesting ? 'جاري التفعيل…' : 'تفعيل واختبار إشعارات الجهاز'}</button>}
          {permission === 'denied' && <p className="text-xs text-amber-700 dark:text-amber-300">الإذن مرفوض. غيّره من إعدادات الموقع.</p>}
          {permission === 'unsupported' && <p className="text-xs">إشعارات الجهاز غير مدعومة هنا؛ الإشعارات الداخلية تعمل.</p>}
          {deviceMessage && <p role="status" className="text-xs text-slate-500 dark:text-slate-300">{deviceMessage}</p>}
          <p className="text-xs text-slate-500 dark:text-slate-400">تعمل إشعارات الجهاز عند السماح بها وأثناء تشغيل الصفحة، وليس بعد إغلاق التطبيق.</p>
        </div>
        <div className="overflow-y-auto p-3 space-y-4">
          {canSeeStock && <div>
            <div className="flex justify-between items-center gap-2 mb-2">
              <h3 className="font-bold text-sm">تنبيهات المخزون ({stock.length})</h3>
              <button type="button" className="text-xs text-blue-700 dark:text-blue-300 underline" onClick={() => { setOpen(false); onOpenBalances(); }}>عرض الأرصدة</button>
            </div>
            {stockFailed ? <p role="status" className="mb-2 text-xs text-amber-700 dark:text-amber-300">تعذّر التحديث؛ هذه آخر البيانات المتاحة.</p> : !lastChecked ? <p className="text-xs">جارٍ فحص المخزون…</p> : null}
            {lastChecked && <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">آخر فحص: {dateLabel(lastChecked)}</p>}
            {lastChecked && !stock.length && !stockFailed && <p className="text-sm text-slate-500 dark:text-slate-400">لا توجد تنبيهات للحدود المحددة.</p>}
            <div className="space-y-2">
              {stock.map(a => <article key={stockKey(a)} className={`rounded-lg border p-2 flex gap-2 ${a.kind === 'out_of_stock' ? 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30' : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30'}`}>
                <AlertTriangle className="w-4 h-4 shrink-0 mt-1" />
                <div className="min-w-0 text-sm">
                  <p className="font-bold">{a.kind === 'out_of_stock' ? 'نفاد المخزون' : 'انخفاض المخزون'} — {a.item_name}</p>
                  <p>المستودع: {a.warehouse_name}</p>
                  <p>الرصيد: {a.balance} | الحد الأدنى: {a.min_quantity}</p>
                </div>
              </article>)}
            </div>
          </div>}
          <div>
            <div className="flex justify-between items-center gap-2 mb-2">
              <h3 className="font-bold text-sm">أخطاء هذه الجلسة ({unread})</h3>
              {unread > 0 && <button type="button" className="text-xs underline" onClick={() => setErrors(prev => prev.map(e => ({ ...e, read: true })))}>تحديد كمقروء</button>}
            </div>
            {!errors.length && <p className="text-sm text-slate-500 dark:text-slate-400">لا توجد أخطاء مسجلة في هذه الجلسة.</p>}
            <div className="space-y-2">
              {errors.map(e => <article key={e.id} className={`flex gap-2 p-2 rounded-lg border ${e.read ? 'border-slate-200 dark:border-slate-700' : 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30'}`}>
                <XCircle className="w-4 h-4 mt-1 shrink-0 text-red-600 dark:text-red-300" />
                <div className="min-w-0 break-words text-sm"><p>{e.message}</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{dateLabel(e.time)}</p></div>
              </article>)}
            </div>
          </div>
        </div>
      </section>}
    </div>
  );
}
