import { readDablakNotes } from './dablak';
import type { Transaction, TransactionType } from './supabase';

export type MovementLocation = 'warehouse' | 'department';
export type MovementSide = 'in' | 'out';
export type ItemMovement = {
  id: string;
  transactionId: string;
  voucherId: string;
  voucherNumber: string;
  transactionType: TransactionType;
  itemId: string;
  itemName: string;
  itemCode: string;
  unit: string;
  locationType: MovementLocation;
  locationId: string;
  locationName: string;
  counterparty: string;
  date: string;
  createdAt: string;
  notes: string | null;
  change: number;
  user?: string;
  event?: 'adjustment' | 'edit' | 'cancel';
};

/**
 * Every approved voucher line is expanded to the locations it actually changes.
 * Warehouse transfers create two rows; department transfers do not touch warehouses.
 * The input must include ALL approved rows for the requested reporting period.
 */
export function expandApprovedMovements(transactions: Transaction[]): ItemMovement[] {
  const output: ItemMovement[] = [];
  for (const tx of transactions) {
    if (tx.status !== 'approved') continue;
    const qty = Number(tx.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      // Invalid rows are excluded; historical positive fractions remain visible without rounding.
      continue;
    }
    const destinationWh = tx.to_warehouse_id;
    const destinationDept = tx.to_department_id ?? null;
    const sourceWhName = tx.warehouses?.name ?? 'مستودع غير معروف';
    const destWhName = tx.to_warehouses?.name ?? 'مستودع غير معروف';
    const sourceDeptName = tx.departments?.name ?? 'قسم غير معروف';
    const destDeptName = tx.to_departments?.name ?? 'قسم غير معروف';
    const add = (locationType: MovementLocation, locationId: string | null, locationName: string, change: number, counterparty: string) => {
      if (!locationId) return;
      output.push({
        id: `${tx.id}-${locationType}-${locationId}`,
        transactionId: tx.id,
        voucherId: tx.voucher_id,
        voucherNumber: tx.transaction_number,
        transactionType: tx.transaction_type,
        itemId: tx.item_id,
        itemName: tx.items?.name ?? 'صنف غير معروف',
        itemCode: tx.items?.code ?? '',
        unit: tx.items?.unit ?? '',
        event: tx.voucher?.inventory_count_id ? 'adjustment' : undefined,
        locationType,
        locationId,
        locationName,
        counterparty,
        date: tx.date,
        createdAt: tx.created_at ?? tx.date,
        notes: readDablakNotes(tx.notes).notes,
        change,
      });
    };

    if (tx.transaction_type === 'receipt') {
      add('warehouse', tx.warehouse_id, sourceWhName, qty, tx.voucher?.inventory_count_id ? 'جرد فعلي' : 'إدخال خارجي');
    } else if (tx.transaction_type === 'issue') {
      add('warehouse', tx.warehouse_id, sourceWhName, -qty, tx.voucher?.inventory_count_id ? 'جرد فعلي' : sourceDeptName);
      add('department', tx.department_id, sourceDeptName, qty, sourceWhName);
    } else if (tx.transaction_type === 'return') {
      add('department', tx.department_id, sourceDeptName, -qty, sourceWhName);
      add('warehouse', tx.warehouse_id, sourceWhName, qty, sourceDeptName);
    } else if (tx.transaction_type === 'transfer_wh') {
      add('warehouse', tx.warehouse_id, sourceWhName, -qty, destWhName);
      add('warehouse', destinationWh, destWhName, qty, sourceWhName);
    } else if (tx.transaction_type === 'transfer_dept') {
      add('department', tx.department_id, sourceDeptName, -qty, destDeptName);
      add('department', destinationDept, destDeptName, qty, sourceDeptName);
    }
  }
  return output.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
