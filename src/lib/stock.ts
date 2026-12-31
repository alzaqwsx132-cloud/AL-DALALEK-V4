import { inventorySessionsEnabled } from './inventorySession';
import { supabase } from './supabase';
import { fetchDepartments, fetchItems, fetchWarehouses } from './database';
import type { BalanceRow, LowStockAlert, StockLevel } from './supabase';

export const STOCK_CHANGED_EVENT = 'stock-changed';

export function notifyStockChanged(): void {
  lowStockInFlight = null;
  window.dispatchEvent(new Event(STOCK_CHANGED_EVENT));
}

export type DepartmentBalanceRow = {
  department_id: string;
  department_name: string;
  department_code: string;
  item_id: string;
  item_name: string;
  item_code: string;
  item_unit: string;
  balance: number;
};

export async function fetchStockLevels(): Promise<StockLevel[]> {
  const { data, error } = await supabase.rpc('read_stock_levels_compact');
  if (!error) {
    if (!Array.isArray(data)) throw new Error('تعذّر قراءة أرصدة المستودعات');
    return (data as StockLevel[]).map(row => ({
      ...row, balance: Number(row.balance),
      min_quantity: row.min_quantity == null ? null : Number(row.min_quantity),
    }));
  }
  if (error.code !== 'PGRST202' && error.code !== '42883') throw error;
  return fetchStockLevelsLegacy();
}

async function fetchStockLevelsLegacy(): Promise<StockLevel[]> {
  const [balanceRes, thresholdRes, items, warehouses] = await Promise.all([
    supabase.from('app_warehouse_stock_balances').select('item_id, warehouse_id, balance'),
    supabase.from('stock_thresholds').select('item_id, warehouse_id, min_quantity'),
    fetchItems(),
    fetchWarehouses(),
  ]);
  if (balanceRes.error) throw balanceRes.error;
  if (thresholdRes.error) throw thresholdRes.error;

  const itemMap = new Map(items.map((i) => [i.id, i]));
  const warehouseMap = new Map(warehouses.map((w) => [w.id, w]));
  const levels = new Map<string, StockLevel>();

  const levelFor = (itemId: string, warehouseId: string): StockLevel | null => {
    const key = `${itemId}|${warehouseId}`;
    const existing = levels.get(key);
    if (existing) return existing;
    const item = itemMap.get(itemId);
    const warehouse = warehouseMap.get(warehouseId);
    if (!item || !warehouse) return null;
    const level: StockLevel = {
      item_id: item.id,
      item_name: item.name,
      item_code: item.code,
      item_unit: item.unit,
      warehouse_id: warehouse.id,
      warehouse_name: warehouse.name,
      warehouse_code: warehouse.code,
      balance: 0,
      min_quantity: null,
    };
    levels.set(key, level);
    return level;
  };

  for (const row of balanceRes.data ?? []) {
    const level = levelFor(row.item_id, row.warehouse_id);
    if (level) level.balance = Number(row.balance);
  }
  for (const row of thresholdRes.data ?? []) {
    const level = levelFor(row.item_id, row.warehouse_id);
    if (level) level.min_quantity = Number(row.min_quantity);
  }

  return Array.from(levels.values());
}

// Balances page only shows items with a non-zero warehouse balance.
export async function fetchBalances(): Promise<BalanceRow[]> {
  const levels = await fetchStockLevels();
  return levels.filter((l) => l.balance !== 0);
}

let lowStockInFlight: Promise<LowStockAlert[]> | null = null;

export function fetchLowStockAlerts(): Promise<LowStockAlert[]> {
  if (!lowStockInFlight) {
    const request = loadLowStockAlerts().finally(() => {
      if (lowStockInFlight === request) lowStockInFlight = null;
    });
    lowStockInFlight = request;
  }
  return lowStockInFlight;
}

async function loadLowStockAlerts(): Promise<LowStockAlert[]> {
  const levels = await fetchStockLevels();
  return levels
    .filter((l) => l.min_quantity !== null && l.min_quantity > 0 && l.balance <= l.min_quantity)
    .map((l): LowStockAlert => ({
      item_id: l.item_id,
      item_name: l.item_name,
      item_code: l.item_code,
      item_unit: l.item_unit,
      warehouse_id: l.warehouse_id,
      warehouse_name: l.warehouse_name,
      balance: l.balance,
      min_quantity: l.min_quantity as number,
      kind: l.balance <= 0 ? 'out_of_stock' : 'low_stock',
    }))
    .sort((a, b) => a.balance - b.balance);
}

export async function fetchItemStockLevels(itemId: string): Promise<StockLevel[]> {
  const [levels, warehouses, items] = await Promise.all([fetchStockLevels(), fetchWarehouses(), fetchItems()]);
  const item = items.find((i) => i.id === itemId);
  if (!item) return [];
  return warehouses.map((w) => {
    const existing = levels.find((l) => l.item_id === itemId && l.warehouse_id === w.id);
    return existing ?? {
      item_id: item.id,
      item_name: item.name,
      item_code: item.code,
      item_unit: item.unit,
      warehouse_id: w.id,
      warehouse_name: w.name,
      warehouse_code: w.code,
      balance: 0,
      min_quantity: null,
    };
  });
}

export async function setStockThreshold(userId: string, itemId: string, warehouseId: string, minQuantity: number): Promise<void> {
  const { error } = await supabase.rpc('set_stock_threshold', {
    ...(inventorySessionsEnabled ? {} : { p_user_id: userId }),
    p_item_id: itemId,
    p_warehouse_id: warehouseId,
    p_min_quantity: minQuantity,
  });
  if (error) throw error;
  notifyStockChanged();
}

export async function fetchDepartmentBalances(): Promise<DepartmentBalanceRow[]> {
  const { data, error } = await supabase.rpc('read_department_balances_compact');
  if (!error) {
    if (!Array.isArray(data)) throw new Error('تعذّر قراءة أرصدة الأقسام');
    // Match the legacy path: only positive department balances are shown.
    return (data as DepartmentBalanceRow[])
      .map(row => ({ ...row, balance: Number(row.balance) }))
      .filter(row => row.balance > 0);
  }
  if (error.code !== 'PGRST202' && error.code !== '42883') throw error;
  return fetchDepartmentBalancesLegacy();
}

async function fetchDepartmentBalancesLegacy(): Promise<DepartmentBalanceRow[]> {
  const [{ data, error }, departments, items] = await Promise.all([
    supabase.from('app_department_stock_balances').select('item_id, department_id, balance'),
    fetchDepartments(),
    fetchItems(),
  ]);
  if (error) throw error;

  const departmentMap = new Map(departments.map((d) => [d.id, d]));
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const rows: DepartmentBalanceRow[] = [];

  for (const row of data ?? []) {
    const balance = Number(row.balance);
    const dept = departmentMap.get(row.department_id);
    const item = itemMap.get(row.item_id);
    if (balance <= 0 || !dept || !item) continue;
    rows.push({
      department_id: dept.id,
      department_name: dept.name,
      department_code: dept.code,
      item_id: item.id,
      item_name: item.name,
      item_code: item.code,
      item_unit: item.unit,
      balance,
    });
  }

  return rows;
}
