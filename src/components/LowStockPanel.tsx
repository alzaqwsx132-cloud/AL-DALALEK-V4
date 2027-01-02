import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { LowStockAlert, Warehouse } from '@/lib/supabase';

type Props = {
  alerts: LowStockAlert[];
  warehouses: Warehouse[];
  selectedWarehouseId: string;
  onSelectWarehouse: (id: string) => void;
  loading: boolean;
};

const selectClass = 'px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-700 text-gray-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500/30';

function AlertRow({ alert }: { alert: LowStockAlert }) {
  const out = alert.kind === 'out_of_stock';
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-gray-800 dark:text-slate-100 truncate">
          {alert.item_name} <span className="text-xs font-mono text-gray-400 dark:text-slate-500">{alert.item_code}</span>
        </p>
        <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
          الرصيد في المستودع:{' '}
          <span className={`font-bold ${out ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-300'}`}>
            {alert.balance.toLocaleString('ar-u-nu-latn')} {alert.item_unit}
          </span>
          <span className="mx-1 text-gray-300 dark:text-slate-600">|</span>
          حد التنبيه: {alert.min_quantity.toLocaleString('ar-u-nu-latn')} {alert.item_unit}
        </p>
      </div>
      <span className={`text-xs font-bold px-2.5 py-1 rounded-full shrink-0 ${out ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>
        {out ? 'نفذ' : 'منخفض'}
      </span>
    </li>
  );
}

function countsOf(alerts: LowStockAlert[]) {
  const out = alerts.filter((a) => a.kind === 'out_of_stock').length;
  return { out, low: alerts.length - out };
}

export default function LowStockPanel({ alerts, warehouses, selectedWarehouseId, onSelectWarehouse, loading }: Props) {
  const isAll = selectedWarehouseId === 'all';
  const selectedWarehouse = warehouses.find((w) => w.id === selectedWarehouseId);
  const scoped = isAll ? alerts : alerts.filter((a) => a.warehouse_id === selectedWarehouseId);
  const totals = countsOf(scoped);

  const groups = isAll
    ? warehouses
        .map((warehouse) => ({ warehouse, rows: alerts.filter((a) => a.warehouse_id === warehouse.id) }))
        .filter((group) => group.rows.length > 0)
    : [];

  return (
    <section className="bg-white dark:bg-slate-800 rounded-xl border border-amber-200 dark:border-amber-800/60 p-5 space-y-4 animate-fade-in">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/40 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-300" />
          </div>
          <div>
            <h2 className="font-bold text-gray-800 dark:text-slate-100">تنبيهات المخزون</h2>
            <p className="text-sm text-gray-500 dark:text-slate-400">
              <span className="font-medium text-red-600 dark:text-red-400">نفذ: {totals.out}</span>
              <span className="mx-2 text-gray-300 dark:text-slate-600">·</span>
              <span className="font-medium text-amber-700 dark:text-amber-300">منخفض: {totals.low}</span>
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="alert-warehouse" className="text-sm text-gray-500 dark:text-slate-400">المستودع</label>
          <select id="alert-warehouse" value={selectedWarehouseId} onChange={(e) => onSelectWarehouse(e.target.value)} className={selectClass}>
            <option value="all">كل المستودعات</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
          </select>
        </div>
      </header>

      <div className="max-h-96 overflow-y-auto">
        {loading ? (
          <p className="text-sm text-gray-400 dark:text-slate-500 text-center py-6">جاري التحميل...</p>
        ) : scoped.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <CheckCircle2 className="w-8 h-8 text-emerald-500 dark:text-emerald-400" />
            <p className="text-sm text-gray-500 dark:text-slate-400">
              {isAll ? 'لا توجد تنبيهات في أي مستودع' : `لا توجد تنبيهات في مستودع ${selectedWarehouse?.name ?? ''}`}
            </p>
          </div>
        ) : isAll ? (
          <div className="space-y-5">
            {groups.map(({ warehouse, rows }) => {
              const counts = countsOf(rows);
              return (
                <div key={warehouse.id}>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <h3 className="text-sm font-bold text-gray-700 dark:text-slate-200">
                      {warehouse.name} <span className="text-xs font-mono font-normal text-gray-400 dark:text-slate-500">({warehouse.code})</span>
                    </h3>
                    <span className="text-xs text-gray-500 dark:text-slate-400">نفذ: {counts.out} · منخفض: {counts.low}</span>
                  </div>
                  <ul className="divide-y divide-gray-100 dark:divide-slate-700">
                    {rows.map((alert) => <AlertRow key={`${alert.item_id}-${alert.warehouse_id}`} alert={alert} />)}
                  </ul>
                </div>
              );
            })}
          </div>
        ) : (
          <ul className="divide-y divide-gray-100 dark:divide-slate-700">
            {scoped.map((alert) => <AlertRow key={alert.item_id} alert={alert} />)}
          </ul>
        )}
      </div>
    </section>
  );
}
