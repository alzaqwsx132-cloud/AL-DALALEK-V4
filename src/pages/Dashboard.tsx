import { useCallback, useEffect, useState } from 'react';
import { Package, Warehouse, Building2, FileText, Boxes, BarChart3 } from 'lucide-react';
import { fetchItems, fetchWarehouses, fetchDepartments } from '@/lib/database';
import { fetchVoucherListSummaries, type VoucherListSummary } from '@/lib/vouchers';
import { fetchLowStockAlerts, STOCK_CHANGED_EVENT } from '@/lib/stock';
import { transactionTypes, voucherTypeConfig } from '@/lib/voucherTypes';
import type { LowStockAlert, TransactionType, Warehouse as WarehouseRecord } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import BarChart from '@/components/BarChart';
import LowStockPanel from '@/components/LowStockPanel';
import { VoucherStatusBadge, VoucherTypeBadge } from '@/components/VoucherBadges';

const ALERT_REFRESH_MS = 30000;

const barColors: Record<TransactionType, string> = {
  receipt: 'bg-emerald-500',
  issue: 'bg-red-500',
  return: 'bg-blue-500',
  transfer_wh: 'bg-orange-500',
  transfer_dept: 'bg-violet-500',
};

export default function Dashboard({ onNavigate, canNavigate }: { onNavigate: (page: string) => void; canNavigate: (page: string) => boolean }) {
  const { hasPermission, hasTransactionTypePermission, user } = useAuth();
  const canDashboard = hasPermission('dashboard', 'view');
  const canItems = canNavigate('items');
  const canWarehouses = canNavigate('warehouses');
  const canDepartments = canNavigate('departments');
  const canVouchers = canNavigate('transactions');
  const canAlerts = canItems && canWarehouses && canNavigate('balances');
  const voucherScope = transactionTypes.filter(type => hasTransactionTypePermission(type, 'view')).join(',');
  const [stats, setStats] = useState({
    items: 0,
    warehouses: 0,
    departments: 0,
    vouchers: 0,
    drafts: 0,
    countByType: Object.fromEntries(transactionTypes.map((type) => [type, 0])) as Record<TransactionType, number>,
  });
  const [recentVouchers, setRecentVouchers] = useState<VoucherListSummary[]>([]);
  const [alerts, setAlerts] = useState<LowStockAlert[]>([]);
  const [warehouseList, setWarehouseList] = useState<WarehouseRecord[]>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('all');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!canDashboard) return;
    try {
      const [items, warehouses, departments, allVouchers, alertRows] = await Promise.all([
        canItems ? fetchItems() : [],
        canWarehouses ? fetchWarehouses() : [],
        canDepartments ? fetchDepartments() : [],
        canVouchers && voucherScope ? fetchVoucherListSummaries(voucherScope.split(',') as TransactionType[]) : [],
        canAlerts ? fetchLowStockAlerts() : [],
      ]);
      const vouchers = allVouchers.filter(voucher => !voucher.inventory_count_id);
      const active = vouchers.filter((v) => v.status !== 'cancelled');
      const countByType = Object.fromEntries(
        transactionTypes.map((type) => [type, active.filter((v) => v.voucher_type === type).length]),
      ) as Record<TransactionType, number>;
      setStats({
        items: items.length,
        warehouses: warehouses.length,
        departments: departments.length,
        vouchers: vouchers.length,
        drafts: vouchers.filter((v) => v.status === 'draft').length,
        countByType,
      });
      setRecentVouchers(vouchers.slice(0, 5));
      setWarehouseList(warehouses);
      setAlerts(alertRows);
    } catch (err) {
      console.error('Failed to load dashboard:', err);
    } finally {
      setLoading(false);
    }
  }, [canDashboard, canItems, canWarehouses, canDepartments, canVouchers, canAlerts, voucherScope]);

  useEffect(() => {
    load();
    window.addEventListener(STOCK_CHANGED_EVENT, load);
    const timer = window.setInterval(load, ALERT_REFRESH_MS);
    return () => {
      window.removeEventListener(STOCK_CHANGED_EVENT, load);
      window.clearInterval(timer);
    };
  }, [load]);

  if (!canDashboard || !user) return null;

  const cards = [
    { label: 'الأصناف', value: stats.items, icon: Package, color: 'blue', page: 'items' },
    { label: 'المستودعات', value: stats.warehouses, icon: Warehouse, color: 'emerald', page: 'warehouses' },
    { label: 'الأقسام', value: stats.departments, icon: Building2, color: 'amber', page: 'departments' },
    { label: 'السندات', value: stats.vouchers, icon: FileText, color: 'slate', page: 'transactions' },
  ];

  const colorMap: Record<string, { bg: string; text: string; border: string }> = {
    blue: { bg: 'bg-blue-50', text: 'text-blue-600', border: 'border-blue-100' },
    emerald: { bg: 'bg-emerald-50', text: 'text-emerald-600', border: 'border-emerald-100' },
    amber: { bg: 'bg-amber-50', text: 'text-amber-600', border: 'border-amber-100' },
    slate: { bg: 'bg-slate-50', text: 'text-slate-600', border: 'border-slate-100' },
  };

  const chartData = transactionTypes.map((type) => ({
    label: voucherTypeConfig[type].label,
    value: stats.countByType[type],
    color: barColors[type],
  }));

  const activeTotal = transactionTypes.reduce((sum, type) => sum + stats.countByType[type], 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800 dark:text-slate-100">لوحة التحكم</h1>
        <p className="text-gray-500 dark:text-slate-400 text-sm mt-1">نظرة عامة على نظام إدارة المستودع</p>
      </div>

      {canAlerts && <LowStockPanel
        alerts={alerts}
        warehouses={warehouseList}
        selectedWarehouseId={selectedWarehouseId}
        onSelectWarehouse={setSelectedWarehouseId}
        loading={loading}
      />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.filter(card => canNavigate(card.page)).map((card) => {
          const c = colorMap[card.color];
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              onClick={() => onNavigate(card.page)}
              className={`bg-white dark:bg-slate-800 rounded-xl border ${c.border} dark:border-slate-700 p-5 hover:shadow-lg transition-all text-right group`}
            >
              <div className="flex items-center justify-between mb-3">
                <div className={`w-12 h-12 rounded-xl ${c.bg} flex items-center justify-center group-hover:scale-110 transition-transform`}>
                  <Icon className={`w-6 h-6 ${c.text}`} />
                </div>
                <Boxes className="w-5 h-5 text-gray-200 group-hover:text-gray-300 transition-colors dark:text-slate-500 dark:group-hover:text-slate-500" />
              </div>
              <p className="text-3xl font-bold text-gray-800 dark:text-slate-100 mb-1">{loading ? '—' : card.value}</p>
              <p className="text-sm text-gray-500 dark:text-slate-400">
                {card.label}
                {card.page === 'transactions' && !loading && stats.drafts > 0 && (
                  <span className="mr-2 text-xs text-amber-700 dark:text-amber-300">({stats.drafts} مسودة)</span>
                )}
              </p>
            </button>
          );
        })}
      </div>

      {canVouchers && voucherScope && <>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 p-5">
          <div className="flex items-center gap-2 mb-4">
            <BarChart3 className="w-5 h-5 text-slate-600 dark:text-slate-400" />
            <h2 className="font-bold text-gray-800 dark:text-slate-100">مخطط السندات حسب النوع</h2>
          </div>
          <BarChart data={chartData} height={220} emptyMessage="لا توجد سندات بعد" />
        </div>

        <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 p-5">
          <h2 className="font-bold text-gray-800 dark:text-slate-100 mb-4">توزيع السندات</h2>
          <div className="space-y-3">
            {transactionTypes.map((type) => {
              const info = voucherTypeConfig[type];
              const Icon = info.icon;
              const count = stats.countByType[type];
              const pct = Math.round((count / (activeTotal || 1)) * 100);
              return (
                <div key={type} className="flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-lg ${info.bg} ${info.color} flex items-center justify-center shrink-0`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-sm font-medium text-gray-700 dark:text-slate-300">{info.label}</span>
                      <span className="text-sm text-gray-500 dark:text-slate-400">{count} ({pct}%)</span>
                    </div>
                    <div className="h-2 bg-gray-100 dark:bg-slate-700 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${barColors[type]} rounded-full transition-all duration-700`}
                        style={{ width: loading ? '0%' : `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-100 dark:border-slate-700 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 dark:border-slate-700 flex items-center justify-between">
          <h2 className="font-bold text-gray-800 dark:text-slate-100">أحدث السندات</h2>
          <button onClick={() => onNavigate('transactions')} className="text-sm text-blue-600 hover:text-blue-700 font-medium dark:text-blue-300 dark:hover:text-blue-300">
            عرض الكل
          </button>
        </div>
        {recentVouchers.length === 0 ? (
          <div className="px-6 py-12 text-center text-gray-400 dark:text-slate-500">
            <FileText className="w-12 h-12 mx-auto mb-3 text-gray-200 dark:text-slate-600" />
            <p className="text-sm">لا توجد سندات بعد</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-50 dark:divide-slate-700">
            {recentVouchers.map((v) => (
              <div key={v.id} className="px-6 py-3 flex items-center justify-between gap-3 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-800 dark:text-slate-200 truncate">
                    {v.materials[0]?.items?.name ?? '—'}{v.materials.length > 1 ? ` (+${v.materials.length - 1})` : ''}
                  </p>
                  <p className="text-xs text-gray-400 dark:text-slate-500">{v.voucher_number} · {v.voucher_date}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <VoucherStatusBadge status={v.status} />
                  <VoucherTypeBadge type={v.voucher_type} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      </>}
    </div>
  );
}
