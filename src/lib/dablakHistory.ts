import { dablakNumberKey, dablakNumberPattern, readDablakNotes, type DablakFields } from './dablak';
import { supabase, type TransactionType, type Voucher, type VoucherLine } from './supabase';

type HistoryRow = Pick<Voucher, 'warehouses' | 'to_warehouses' | 'departments' | 'to_departments'> & {
  id: string;
  date: string;
  item_id: string;
  warehouse_id: string | null;
  to_warehouse_id: string | null;
  department_id: string | null;
  to_department_id: string | null;
  status: VoucherLine['status'];
  notes: string | null;
  items: VoucherLine['items'];
  voucher: Pick<Voucher, 'id' | 'voucher_number' | 'voucher_type' | 'status' | 'approved_at' | 'cancelled_at'>;
};

export type DablakHistoryEntry = Omit<HistoryRow, 'notes'> & { dablak: DablakFields };

export async function fetchDablakHistory(
  number: string,
  allowedTypes: TransactionType[],
  signal: AbortSignal,
  itemId?: string,
): Promise<DablakHistoryEntry[]> {
  const pattern = dablakNumberPattern(number);
  if (!pattern) throw new Error('أدخل رقم الدبلك بالأرقام فقط.');
  return readDablakHistory(pattern, new Set([dablakNumberKey(number)]), allowedTypes, signal, itemId);
}

export async function fetchDablakHistoryForBatch(
  itemId: string,
  numbers: readonly string[],
  allowedTypes: TransactionType[],
  signal?: AbortSignal,
) {
  const requested = new Set(numbers.map(dablakNumberKey));
  if (!requested.size) return [];
  return readDablakHistory('⟦بيانات الدبلك⟧', requested, allowedTypes, signal, itemId, true);
}

async function readDablakHistory(
  pattern: string,
  requested: Set<string>,
  allowedTypes: TransactionType[],
  signal?: AbortSignal,
  itemId?: string,
  approvedOnly = false,
): Promise<DablakHistoryEntry[]> {
  if (!allowedTypes.length) return [];

  // Query every matching transaction, independently of the voucher list and
  // its embedded line limit. Existing row permissions apply to both tables.
  const matches: DablakHistoryEntry[] = [];
  const pageSize = 200;
  for (let offset = 0; !signal?.aborted; offset += pageSize) {
    const query = supabase.from('transactions').select(`
      id, date, item_id, notes, status, warehouse_id, to_warehouse_id, department_id, to_department_id,
      items:items!transactions_item_id_fkey!inner(name, code, unit),
      warehouses:transactions_warehouse_id_fkey(name, code),
      departments:transactions_department_id_fkey(name, code),
      to_warehouses:transactions_to_warehouse_id_fkey(name, code),
      to_departments:transactions_to_department_id_fkey(name, code),
      voucher:vouchers!transactions_voucher_id_fkey!inner(id, voucher_number, voucher_type, status, approved_at, cancelled_at)
    `)
      .filter('notes', 'match', pattern)
      .in('voucher.voucher_type', allowedTypes);
    if (itemId) query.eq('item_id', itemId);
    if (approvedOnly) query.eq('status', 'approved').eq('voucher.status', 'approved');
    if (signal) query.abortSignal(signal);
    const { data, error } = await query
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + pageSize - 1);

    if (error) throw error;
    const page = (data ?? []) as unknown as HistoryRow[];
    for (const { notes, ...row } of page) {
      const { dablak } = readDablakNotes(notes);
      if (dablak && requested.has(dablakNumberKey(dablak.dablakNumber)) && allowedTypes.includes(row.voucher.voucher_type)) {
        matches.push({ ...row, dablak });
      }
    }
    if (page.length < pageSize) break;
  }
  return matches;
}
