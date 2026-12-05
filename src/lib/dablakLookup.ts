import { dablakNumberKey, dablakNumberMatches, readDablakNotes, type DablakFields } from './dablak';
import type { DablakHistoryEntry } from './dablakHistory';
import type { Voucher, VoucherLine } from './supabase';

type LocationFields = 'warehouse_id' | 'to_warehouse_id' | 'department_id' | 'to_department_id';
export type LocationChoice = Record<LocationFields, string | null>;
type StoredLocations = Pick<VoucherLine, LocationFields>;
type Movement = Pick<DablakHistoryEntry, LocationFields | 'dablak' | 'status' | 'voucher'>;

export function effectiveVoucherLocations(
  form: LocationChoice,
  original?: LocationChoice | null,
  stored?: StoredLocations,
): LocationChoice {
  return {
    warehouse_id: (form.warehouse_id ?? '') !== (original?.warehouse_id ?? '') ? form.warehouse_id : stored?.warehouse_id ?? form.warehouse_id,
    to_warehouse_id: (form.to_warehouse_id ?? '') !== (original?.to_warehouse_id ?? '') ? form.to_warehouse_id : stored?.to_warehouse_id ?? form.to_warehouse_id,
    department_id: (form.department_id ?? '') !== (original?.department_id ?? '') ? form.department_id : stored?.department_id ?? form.department_id,
    to_department_id: (form.to_department_id ?? '') !== (original?.to_department_id ?? '') ? form.to_department_id : stored?.to_department_id ?? form.to_department_id,
  };
}

const key = (kind: 'warehouse' | 'department', id: string | null) => id ? `${kind}:${id}` : null;

export function dablakRoute(type: Voucher['voucher_type'], locations: LocationChoice) {
  const warehouse = key('warehouse', locations.warehouse_id);
  const department = key('department', locations.department_id);
  switch (type) {
    case 'receipt': return { from: null, to: warehouse };
    case 'issue': return { from: warehouse, to: department };
    case 'return': return { from: department, to: warehouse };
    case 'transfer_wh': return { from: warehouse, to: key('warehouse', locations.to_warehouse_id) };
    case 'transfer_dept': return { from: department, to: key('department', locations.to_department_id) };
  }
}

export function resolveDablakSerial(
  history: Movement[],
  source: string,
  editingVoucherId?: string,
) {
  const approved = history.filter(row =>
    row.voucher.id !== editingVoucherId && row.status === 'approved' && row.voucher.status === 'approved',
  );
  const receipts = approved.filter(row => row.voucher.voucher_type === 'receipt');
  if (receipts.length !== 1) {
    throw new Error(receipts.length > 1
      ? 'لهذا الدبلك أكثر من إدخال معتمد. راجع سجل الدبلك.'
      : 'تعذّر العثور على إدخال معتمد لهذا الرقم ضمن السندات المتاحة لك.');
  }
  const serial = receipts[0].dablak;
  const positions = new Map<string, number>();
  for (const entry of approved) {
    const { from, to } = dablakRoute(entry.voucher.voucher_type, entry);
    if (!to || (entry.voucher.voucher_type !== 'receipt' && !from) ||
        !dablakNumberMatches(entry.dablak.serialFrom, serial.serialFrom) ||
        !dablakNumberMatches(entry.dablak.serialTo, serial.serialTo)) {
      throw new Error('تعذّر التحقق من تسلسل الدبلك أو موقعه. راجع سجل الدبلك.');
    }
    positions.set(to, (positions.get(to) ?? 0) + 1);
    if (from) positions.set(from, (positions.get(from) ?? 0) - 1);
  }
  if (positions.get(source) !== 1 || [...positions].some(([site, count]) => site !== source && count !== 0)) {
    throw new Error('الدبلك غير متاح في المصدر المحدد حسب الحركات المعتمدة التي يمكنك عرضها.');
  }
  return serial;
}

export function recordedBundleAtRoute(
  voucher: Voucher,
  itemId: string,
  route: ReturnType<typeof dablakRoute>,
): Map<string, DablakFields> {
  const stored = new Map<string, DablakFields>();
  const conflicting = new Set<string>();
  for (const line of voucher.lines) {
    if (line.item_id !== itemId) continue;
    const original = dablakRoute(voucher.voucher_type, effectiveVoucherLocations(voucher, voucher, line));
    if (original.from !== route.from || original.to !== route.to) continue;
    const { dablak } = readDablakNotes(line.notes);
    if (!dablak) continue;
    const number = dablakNumberKey(dablak.dablakNumber);
    if (stored.has(number)) conflicting.add(number);
    stored.set(number, dablak);
  }
  for (const number of conflicting) stored.delete(number);
  return stored;
}

export function resolveDablakBatchFromHistory(
  numbers: readonly string[],
  history: DablakHistoryEntry[],
  source: string,
  voucherId: string,
  existing: ReadonlyMap<string, DablakFields>,
) {
  const byNumber = new Map<string, DablakHistoryEntry[]>();
  for (const entry of history) {
    const number = dablakNumberKey(entry.dablak.dablakNumber);
    const entries = byNumber.get(number) ?? [];
    entries.push(entry);
    byNumber.set(number, entries);
  }
  return numbers.map(number => {
    const key = dablakNumberKey(number);
    try {
      return existing.get(key) ?? resolveDablakSerial(byNumber.get(key) ?? [], source, voucherId);
    } catch (error) {
      throw new Error(`الدبلك ${number} — ${error instanceof Error ? error.message : 'تعذّر جلب التسلسل.'}`);
    }
  });
}
