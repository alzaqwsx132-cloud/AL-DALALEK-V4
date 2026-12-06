import { supabase } from './supabase';
import type { TransactionType, Voucher, VoucherLine } from './supabase';
import { inventorySessionsEnabled } from './inventorySession';
import { notifyStockChanged } from './stock';
import { writeDablakNotes, type DablakFields } from './dablak';

// Read headers and lines separately so a bulk voucher cannot make the entire
// voucher list exceed the API statement timeout or truncate embedded rows.
const voucherLineSelect = `
  id, voucher_id, item_id, quantity, quantity2, quantity3, notes, line_no, status, transaction_type,
  warehouse_id, to_warehouse_id, department_id, to_department_id
`;

const voucherSelect = `
  *,
  warehouses:vouchers_warehouse_id_fkey(name, code),
  to_warehouses:vouchers_to_warehouse_id_fkey(name, code),
  departments:vouchers_department_id_fkey(name, code),
  to_departments:vouchers_to_department_id_fkey(name, code)
`;

type VoucherHeader = Omit<Voucher, 'lines'>;
type RawVoucherLine = Omit<VoucherLine, 'items'> & { voucher_id: string };
type ItemSummary = NonNullable<VoucherLine['items']> & { id: string };

function isReadTimeout(error: { code?: string; message?: string }) {
  return error.code === '57014' || /statement timeout|timed out/i.test(error.message ?? '');
}

async function fetchVoucherLines(headers: VoucherHeader[]): Promise<Voucher[]> {
  if (!headers.length) return [];
  // Larger pages reduce network round trips; limit parallelism so the database
  // is not flooded. Each page retains deterministic ordering and retries
  // with a smaller size if a statement times out.
  const batches: string[][] = [];
  for (let start = 0; start < headers.length; start += 40) {
    batches.push(headers.slice(start, start + 40).map(v => v.id));
  }
  async function readBatch(ids: string[]): Promise<RawVoucherLine[]> {
    const rows: RawVoucherLine[] = [];
    let offset = 0;
    let size = 250;
    for (;;) {
      const { data, error } = await supabase.from('transactions').select(voucherLineSelect)
        .in('voucher_id', ids).order('voucher_id').order('line_no').order('id')
        .range(offset, offset + size - 1);
      if (error) {
        if (isReadTimeout(error) && size > 10) { size = Math.max(10, Math.floor(size / 2)); continue; }
        throw error;
      }
      const page = (data ?? []) as unknown as RawVoucherLine[];
      rows.push(...page);
      offset += page.length;
      if (page.length < size) return rows;
    }
  }
  const raw: RawVoucherLine[] = [];
  for (let start = 0; start < batches.length; start += 3) {
    const result = await Promise.all(batches.slice(start, start + 3).map(readBatch));
    for (const rows of result) raw.push(...rows);
  }

  const itemIds = [...new Set(raw.map(line => line.item_id))];
  const items = new Map<string, ItemSummary>();
  for (let start = 0; start < itemIds.length; start += 25) {
    const { data, error } = await supabase.from('items').select('id,name,code,unit')
      .in('id', itemIds.slice(start, start + 25));
    if (error) throw error;
    for (const item of (data ?? []) as unknown as ItemSummary[]) items.set(item.id, item);
  }
  const grouped = new Map<string, VoucherLine[]>();
  for (const { voucher_id, ...line } of raw) {
    const item = items.get(line.item_id);
    const lines = grouped.get(voucher_id) ?? [];
    lines.push({ ...line, items: item ? { name: item.name, code: item.code, unit: item.unit } : null });
    grouped.set(voucher_id, lines);
  }
  return headers.map(v => ({ ...v, lines: (grouped.get(v.id) ?? []).sort((a, b) => a.line_no - b.line_no) }));
}

export async function fetchVouchers(types?: TransactionType[]): Promise<Voucher[]> {
  if (types?.length === 0) return [];
  const headers: VoucherHeader[] = [];
  let size = 200;
  for (;;) {
    const query = supabase.from('vouchers').select(voucherSelect)
      .order('created_at', { ascending: false }).order('id')
      .range(headers.length, headers.length + size - 1);
    const { data, error } = await (types ? query.in('voucher_type', types) : query);
    if (error) {
      if (isReadTimeout(error) && size > 5) { size = Math.max(5, Math.floor(size / 2)); continue; }
      throw error;
    }
    const page = (data ?? []) as unknown as VoucherHeader[];
    headers.push(...page);
    if (page.length < size) break;
  }
  return fetchVoucherLines(headers);
}

// List summaries are intentionally not Voucher objects: detailed lines are
// always loaded separately before opening, printing an individual voucher or editing.
export type VoucherMaterialSummary = Pick<VoucherLine, 'item_id' | 'quantity' | 'items'>;
export type VoucherListSummary = Omit<Voucher, 'lines'> & { materials: VoucherMaterialSummary[] };

export async function fetchVoucherListSummaries(types: TransactionType[]): Promise<VoucherListSummary[]> {
  if (!types.length) return [];
  const rows: VoucherListSummary[] = [];
  let size = 200;
  for (;;) {
    const { data, error } = await supabase.rpc('read_voucher_list_summary', {
      p_types: types, p_offset: rows.length, p_limit: size,
    });
    if (error) {
      if (error.code === 'PGRST202' || error.code === '42883') {
        // Safe compatibility path for another deployment without the migration.
        return (await fetchVouchers(types)).map(({ lines, ...header }) => ({ ...header, materials: lines }));
      }
      if (isReadTimeout(error) && size > 10) { size = Math.max(10, Math.floor(size / 2)); continue; }
      throw error;
    }
    if (!Array.isArray(data)) throw new Error('تعذّر قراءة ملخص السندات');
    const page = data as VoucherListSummary[];
    rows.push(...page);
    if (page.length < size) return rows;
  }
}

export async function fetchVoucherById(id: string): Promise<Voucher> {
  const { data, error } = await supabase.from('vouchers').select(voucherSelect).eq('id', id).single();
  if (error) throw error;
  const [voucher] = await fetchVoucherLines([data as unknown as VoucherHeader]);
  return voucher;
}

export function hasHistoricalVoucherFractions(voucher?: Voucher | null): boolean {
  return voucher?.lines.some(line => [line.quantity,line.quantity2,line.quantity3]
    .some(value => value != null && !Number.isInteger(Number(value)))) ?? false;
}

export type VoucherLineInput = {
  itemId: string;
  warehouseId?: string | null;
  toWarehouseId?: string | null;
  departmentId?: string | null;
  toDepartmentId?: string | null;
  quantity: number;
  previousLineId?: string;
  dablak?: DablakFields;
  notes: string | null;
};

export async function createVoucher(v: {
  userId: string;
  requestId: string;
  transactionType: TransactionType;
  warehouseId: string | null;
  toWarehouseId: string | null;
  departmentId: string | null;
  toDepartmentId: string | null;
  date: string;
  notes: string | null;
  lines: VoucherLineInput[];
  approve: boolean;
}): Promise<string> {
  const { data, error } = await supabase.rpc('create_voucher', {
    ...(inventorySessionsEnabled ? {} : { p_user_id: v.userId }),
    p_request_id: v.requestId,
    p_voucher_type: v.transactionType,
    p_voucher_date: v.date,
    p_warehouse_id: v.warehouseId,
    p_to_warehouse_id: v.toWarehouseId,
    p_department_id: v.departmentId,
    p_to_department_id: v.toDepartmentId,
    p_notes: v.notes,
    p_lines: v.lines.map((line) => ({
      item_id: line.itemId,
      warehouse_id: line.warehouseId ?? null,
      to_warehouse_id: line.toWarehouseId ?? null,
      department_id: line.departmentId ?? null,
      to_department_id: line.toDepartmentId ?? null,
      quantity: line.quantity,
      notes: writeDablakNotes(line.notes, line.dablak, line.quantity),
    })),
    p_approve: v.approve,
  });
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('Unexpected create_voucher response');
  notifyStockChanged();
  return data;
}

export async function editVoucher(v: {
  userId: string;
  voucherId: string;
  requestId: string;
  expectedRevision: number;
  warehouseId: string | null;
  toWarehouseId: string | null;
  departmentId: string | null;
  toDepartmentId: string | null;
  notes: string | null;
  lines: VoucherLineInput[];
  reason: string;
}): Promise<void> {
  const params = {
    p_voucher_id: v.voucherId,
    p_warehouse_id: v.warehouseId,
    p_to_warehouse_id: v.toWarehouseId,
    p_department_id: v.departmentId,
    p_to_department_id: v.toDepartmentId,
    p_notes: v.notes,
    p_lines: v.lines.map((line) => ({
      item_id: line.itemId,
      warehouse_id: line.warehouseId ?? null,
      to_warehouse_id: line.toWarehouseId ?? null,
      department_id: line.departmentId ?? null,
      to_department_id: line.toDepartmentId ?? null,
      quantity: line.quantity,
      previous_line_id: line.previousLineId,
      notes: writeDablakNotes(line.notes, line.dablak, line.quantity),
    })),
    p_reason: v.reason,
  };
  const { error } = inventorySessionsEnabled
    ? await supabase.rpc('edit_inventory_voucher', { ...params, p_expected_revision: v.expectedRevision, p_request_id: v.requestId })
    : await supabase.rpc('edit_voucher', { ...params, p_user_id: v.userId });
  if (error) throw error;
  notifyStockChanged();
}

export async function approveVoucher(userId: string, voucherId: string): Promise<void> {
  const { error } = await supabase.rpc('approve_voucher', { ...(inventorySessionsEnabled ? {} : {p_user_id: userId}), p_voucher_id: voucherId });
  if (error) throw error;
  notifyStockChanged();
}

export async function cancelVoucher(userId: string, voucherId: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('cancel_voucher', { ...(inventorySessionsEnabled ? {} : {p_user_id: userId}), p_voucher_id: voucherId, p_reason: reason });
  if (error) throw error;
  notifyStockChanged();
}


export async function ensureDablakBulkReady(): Promise<void> {
  const {data,error}=await supabase.rpc('dablak_bulk_ready');
  if (error?.code==='PGRST202' || error?.code==='42883')
    throw new Error('يجب تفعيل ترحيل الدبالك بالجملة في قاعدة البيانات قبل حفظ الدفعة.');
  if (error || data!==true) throw new Error('تعذّر التحقق من جاهزية قاعدة البيانات لإدخال الدبالك بالجملة.');
}

export async function fetchDablakForIssue(itemId:string,warehouseId:string,number:string):Promise<DablakFields[]> {
  const {data,error}=await supabase.rpc('dablak_available_for_issue',{p_item:itemId,p_warehouse:warehouseId,p_number:number.trim() || null});
  if (error?.code==='PGRST202' || error?.code==='42883') throw new Error('اختيار الدبالك يحتاج تفعيل ترحيل الدبالك بالجملة.');
  if (error) throw new Error(error.message);
  return (data as {dablak_number:string;serial_from:string;serial_to:string}[] ?? []).map(row=>({
    dablakNumber:row.dablak_number,serialFrom:row.serial_from,serialTo:row.serial_to,
  }));
}

export async function fetchDablakForMovement(
  type: Exclude<TransactionType, 'receipt'>,
  itemId: string,
  sourceId: string,
  destinationId: string,
  numbers: string[],
): Promise<DablakFields[]> {
  // Keep each response within the project's API row limit. The voucher
  // itself is still saved and approved in one database transaction.
  const bundles: DablakFields[] = [];
  const pageSize = 200;
  for (let offset = 0; offset < numbers.length;) {
    // Avoid a final one-number call: the bulk lookup requires two numbers.
    const remaining = numbers.length - offset;
    const size = remaining === pageSize + 1 ? pageSize + 1 : pageSize;
    const requested = numbers.slice(offset, offset + size);
    const { data, error } = await supabase.rpc('resolve_dablak_bulk_movement', {
      p_type: type,
      p_item: itemId,
      p_source: sourceId,
      p_destination: destinationId,
      p_numbers: requested,
    });
    if (error?.code === 'PGRST202' || error?.code === '42883') {
      throw new Error('يجب تفعيل ترحيل حركات الدبالك بالجملة في قاعدة البيانات أولًا.');
    }
    if (error) throw new Error(error.message);
    const rows = data as { dablak_number: string; serial_from: string; serial_to: string }[] | null;
    if (!rows || rows.length !== requested.length) throw new Error('تعذر استرجاع جميع أرقام الدبالك من المصدر.');
    for (const row of rows) {
      bundles.push({ dablakNumber: row.dablak_number, serialFrom: row.serial_from, serialTo: row.serial_to });
    }
    offset += requested.length;
  }
  return bundles;
}

export async function ensureDablakIssueGuard(): Promise<void> {
  const { data, error } = await supabase.rpc('dablak_issue_guard_ready');
  if (error || data !== true) throw new Error('تعذّر التحقق من حماية صرف الدبالك في قاعدة البيانات. لم يُحفظ السند.');
}
