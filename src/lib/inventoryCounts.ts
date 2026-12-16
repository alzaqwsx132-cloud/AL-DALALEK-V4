import { supabase } from './supabase';
import type { DablakFields } from './dablak';
import { inventorySessionsEnabled } from './inventorySession';
import { stocktakeRpc } from './stocktakeAccount';
import { notifyStockChanged } from './stock';
export { validateCountQuantity } from './inventoryCountValidation';

export type CountStatus = 'draft' | 'counting' | 'submitted' | 'approved' | 'closed' | 'cancelled';
export type CountScope = 'full' | 'partial';
export type InventoryCountDablakLine = { id: string; dablak_number: string; serial_from: string; serial_to: string; };
export type InventoryCountLine = {
  id: string;
  count_id: string;
  item_id: string;
  expected_quantity: number;
  counted_quantity: number | null;
  base_unit: string;
  notes: string | null;
  item: { id: string; name: string; code: string; unit: string } | null;
  dablak_lines: InventoryCountDablakLine[];
};
export type InventoryCount = {
  id: string;
  warehouse_id: string;
  scope: CountScope;
  status: CountStatus;
  count_date: string;
  notes: string | null;
  created_at: string;
  approved_at: string | null;
  warehouse: { name: string } | null;
  adjustment: { id: string; voucher_number: string }[];
  lines: InventoryCountLine[];
};

export async function getInventoryCounts(): Promise<InventoryCount[]> {
  if (!inventorySessionsEnabled) return stocktakeRpc<InventoryCount[]>('read_stocktake_counts');
  const rows: InventoryCount[] = [];
  const pageSize = 200;
  for (;;) {
    const { data, error } = await supabase.from('inventory_counts').select(`
      id, warehouse_id, scope, status, count_date, notes, created_at, approved_at,
      warehouse:warehouses(name),
      adjustment:vouchers!vouchers_inventory_count_id_fkey(id,voucher_number),
      lines:inventory_count_lines(id, count_id, item_id, expected_quantity, counted_quantity, base_unit, notes,
        item:items(id, name, code, unit),
        dablak_lines:inventory_count_dablak_lines(id,dablak_number,serial_from,serial_to))
    `).order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(rows.length, rows.length + pageSize - 1);
    if (error) throw error;
    const page = (data ?? []) as unknown as InventoryCount[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

async function countOperation<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!inventorySessionsEnabled) return stocktakeRpc<T>('app_' + name, args);
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data as T;
}

export async function createInventoryCount(warehouseId: string, scope: CountScope, itemIds: string[], notes: string): Promise<string> {
  const data = await countOperation<string>('start_inventory_count', {
    p_warehouse_id: warehouseId, p_scope: scope, p_item_ids: scope === 'partial' ? itemIds : null, p_notes: notes || null,
  });
  if (typeof data !== 'string') throw new Error('لم يتم إرجاع رقم الجرد');
  return data;
}
export async function saveInventoryCountLine(id: string, itemId: string, quantity: number, notes: string): Promise<void> {
  await countOperation<void>('save_inventory_count_line', {
    p_count_id: id, p_item_id: itemId, p_quantity: quantity, p_notes: notes || null,
  });
}
export async function saveInventoryCountDablak(countId: string, itemId: string, dablakNumber: string, serialFrom: string, serialTo: string): Promise<string> {
  return countOperation<string>('save_inventory_count_dablak', { p_count_id: countId, p_item_id: itemId, p_dablak_number: dablakNumber, p_serial_from: serialFrom, p_serial_to: serialTo });
}
export async function deleteInventoryCountDablak(id: string): Promise<void> {
  await countOperation<void>('delete_inventory_count_dablak', { p_id: id });
}
export async function saveInventoryCountDablakBatch(
  countId: string,
  itemId: string,
  bundles: DablakFields[],
): Promise<InventoryCountDablakLine[]> {
  const data = await countOperation<InventoryCountDablakLine[]>('save_inventory_count_dablak_batch', {
    p_count_id: countId,
    p_item_id: itemId,
    p_rows: bundles.map(bundle => ({
      dablak_number: bundle.dablakNumber,
      serial_from: bundle.serialFrom,
      serial_to: bundle.serialTo,
    })),
  });
  if (!Array.isArray(data) || data.length !== bundles.length) {
    throw new Error('لم يرجع النظام جميع أرقام الدبالك التي تم حفظها.');
  }
  return data;
}
export async function submitInventoryCount(id: string): Promise<void> {
  await countOperation<void>('submit_inventory_count', { p_count_id: id });
  notifyStockChanged();
}
export async function approveInventoryCount(id: string, reason: string): Promise<void> {
  await countOperation<void>('approve_inventory_count', { p_count_id: id, p_reason: reason || null });
  notifyStockChanged();
}
export async function cancelInventoryCount(id: string, reason: string): Promise<void> {
  await countOperation<void>('cancel_inventory_count', { p_count_id: id, p_reason: reason });
}

export async function closeInventoryCount(id: string): Promise<void> {
  await countOperation<void>('close_inventory_count', { p_count_id: id });
}
