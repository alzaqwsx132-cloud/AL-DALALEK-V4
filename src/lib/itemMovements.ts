import { supabase } from './supabase';
import type { AuditLogEntry, Transaction, TransactionType } from './supabase';
import { inventorySessionsEnabled } from './inventorySession';
import { expandApprovedMovements, type ItemMovement } from './itemMovementLogic';
import { fetchDepartments, fetchItems, fetchWarehouses } from './database';
import { getSnapshotLines, type AuditSnapshot } from './voucherAudit';
export { expandApprovedMovements } from './itemMovementLogic';
export type { ItemMovement, MovementLocation, MovementSide } from './itemMovementLogic';


/** Page until exhausted. Don't silently pretend the first PostgREST page is the entire ledger. */
async function fetchMovementTransactions(): Promise<Transaction[]> {
  const pageSize = 500;
  const maxRows = 25000;
  const all: Transaction[] = [];
  for (let offset = 0; offset <= maxRows; offset += pageSize) {
    const query = supabase.from('transactions').select(`
      id, voucher_id, transaction_number, transaction_type, item_id, warehouse_id,
      department_id, to_warehouse_id, to_department_id, quantity, date, notes,
      created_at, status, line_no,
      voucher:vouchers!transactions_voucher_id_fkey(inventory_count_id,status,approved_at,cancelled_at,cancel_reason),
      items:transactions_item_id_fkey(name, code, unit),
      warehouses:transactions_warehouse_id_fkey(name, code),
      departments:transactions_department_id_fkey(name, code),
      to_warehouses:transactions_to_warehouse_id_fkey(name, code),
      to_departments:transactions_to_department_id_fkey(name, code)
    `);
    const { data, error } = await (inventorySessionsEnabled ? query.in('status', ['approved','cancelled']) : query.eq('status', 'approved')).order('date', { ascending: true }).order('id', { ascending: true }).range(offset, offset + pageSize - 1);
    if (error) throw error;
    const batch = (data ?? []) as unknown as Transaction[];
    all.push(...batch);
    if (batch.length < pageSize) return all;
    if (all.length >= maxRows) throw new Error('سجل حركة الأصناف كبير جداً؛ يلزم إضافة استعلام صفحات على الخادم قبل عرض تقرير كامل.');
  }
  return all;
}

export async function fetchItemMovements(types: TransactionType[]): Promise<ItemMovement[]> {
  const transactions = await fetchMovementTransactions();
  if (!inventorySessionsEnabled) return expandApprovedMovements(transactions.filter(row =>
    row.voucher?.inventory_count_id || types.includes(row.transaction_type)));

  const distinctIds = [...new Set(transactions.map(row => row.voucher_id))];
  const authors = new Map<string, { approved_name: string | null; cancelled_name: string | null }>();
  for (let offset = 0; offset < distinctIds.length; offset += 200) {
    const { data, error } = await supabase.rpc('inventory_movement_users', { p_voucher_ids: distinctIds.slice(offset, offset + 200) });
    if (error) throw error;
    for (const row of data ?? []) authors.set(row.id, row);
  }

  const allowed = transactions.filter(row => authors.has(row.voucher_id));
  const current = allowed.filter(row => row.status === 'approved');
  const history: ItemMovement[] = [];
  const firstEdits = new Map<string, { original: Transaction[]; date: string }>();
  const txById = new Map(allowed.map(row => [row.id, row]));
  const cancellationBase = allowed.filter(row => row.status === 'cancelled' && row.voucher?.approved_at);
  for (const row of expandApprovedMovements(cancellationBase.map(tx => ({ ...tx, status: 'approved' })))) {
    const source = txById.get(row.transactionId);
    const date = source?.voucher?.cancelled_at;
    if (!date) continue;
    history.push({ ...row, id: `cancel-${row.id}`, date: date.slice(0,10), createdAt: date,
      event: 'cancel', change: -row.change, notes: source.voucher?.cancel_reason ?? null,
      user: authors.get(row.voucherId)?.cancelled_name ?? undefined });
  }
  const [items, warehouses, departments] = await Promise.all([fetchItems(), fetchWarehouses(), fetchDepartments()]);
  const currentByItem = new Map(items.map(row => [row.id, row]));
  const warehousesById = new Map(warehouses.map(row => [row.id, row]));
  const departmentsById = new Map(departments.map(row => [row.id, row]));
  const voucherRows = new Map(allowed.map(row => [row.voucher_id, row]));
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.rpc('inventory_movement_edits', { p_limit: 500, p_offset: offset });
    if (error) throw error;
    const entries = (data ?? []) as AuditLogEntry[];
    for (const entry of entries) {
      const before = entry.old_data ?? {};
      const after = entry.new_data ?? {};
      const voucherId = entry.record_id ?? '';
      const existing = voucherRows.get(voucherId);
      if (!existing || !entry.created_at) continue;
      const kind = String(after.voucher_type ?? before.voucher_type ?? existing?.transaction_type) as TransactionType;
      const date = entry.created_at;
      const normalize = (line: AuditSnapshot, index: number): Transaction => {
        const itemId = String(line.item_id ?? '');
        const fallback = currentByItem.get(itemId);
        const link = (name: unknown, current?: { name: string; code: string }) =>
          typeof name === 'string' ? { name, code: current?.code ?? '' } : current;
        return {
          id: `${entry.id}-${index}`, voucher_id: entry.record_id ?? '',
          transaction_number: existing.transaction_number, transaction_type: kind,
          item_id: itemId, warehouse_id: String(line.warehouse_id ?? ''),
          to_warehouse_id: line.to_warehouse_id ? String(line.to_warehouse_id) : null,
          department_id: line.department_id ? String(line.department_id) : null,
          to_department_id: line.to_department_id ? String(line.to_department_id) : null,
          quantity: Number(line.quantity), date: date.slice(0,10), created_at: date,
          notes: String(after.reason ?? entry.description ?? ''), status: 'approved', line_no: index + 1,
          items: { name: String(line.item_name ?? fallback?.name ?? 'صنف غير معروف'),
            code: String(line.item_code ?? fallback?.code ?? ''), unit: String(line.unit ?? fallback?.unit ?? '') },
          warehouses: link(line.warehouse_name, warehousesById.get(String(line.warehouse_id))),
          to_warehouses: link(line.to_warehouse_name, warehousesById.get(String(line.to_warehouse_id))),
          departments: link(line.department_name, departmentsById.get(String(line.department_id))),
          to_departments: link(line.to_department_name, departmentsById.get(String(line.to_department_id))),
        };
      };
      const firstEdit = firstEdits.get(voucherId);
      if (!firstEdit || firstEdit.date > date) {
        const original = getSnapshotLines(before).map(normalize).map(row => ({
          ...row, transaction_number: existing.transaction_number, date: existing.date,
          created_at: existing.voucher?.approved_at ?? existing.created_at ?? existing.date,
        }));
        firstEdits.set(voucherId, { original, date });
      }
      const changes = new Map<string, ItemMovement>();
      for (const [snapshot, sign] of [[before, -1], [after, 1]] as const) {
        for (const row of expandApprovedMovements(getSnapshotLines(snapshot).map(normalize))) {
          const key = `${row.itemId}|${row.locationType}|${row.locationId}`;
          const previous = changes.get(key);
          changes.set(key, { ...row, id: `edit-${entry.id}-${key}`, event: 'edit',
            user: String(after.editor_name ?? entry.user_name ?? ''), change: (previous?.change ?? 0) + sign * row.change });
        }
      }
      history.push(...[...changes.values()].filter(row => row.change !== 0));
    }
    if (entries.length < 500) break;
  }
  const originals = [
    ...current.filter(row => !firstEdits.has(row.voucher_id)),
    ...cancellationBase.filter(row => !firstEdits.has(row.voucher_id)).map(row => ({ ...row, status: 'approved' as const })),
    ...[...firstEdits.values()].flatMap(record => record.original),
  ];
  const output = expandApprovedMovements(originals).map(row => ({ ...row, user: authors.get(row.voucherId)?.approved_name ?? undefined }));
  return [...output, ...history].sort((a,b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function safeCsvCell(text: string | number): string {
  const value = String(text);
  // Prevent CSV formula injection when opened in Excel.
  const cleaned = typeof text === 'number' ? value : (/^[=+@\-\t\r]/.test(value) ? `'${value}` : value);
  return `"${cleaned.replace(/"/g, '""')}"`;
}

export function exportCsv(filename: string, headers: string[], rows: (string | number)[][]): void {
  const csv = '\ufeff' + [headers, ...rows].map((row) => row.map(safeCsvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
