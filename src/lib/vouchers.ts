import { supabase } from './supabase';
import type { TransactionType, Voucher, VoucherLine } from './supabase';
import { inventorySessionsEnabled } from './inventorySession';
import { notifyStockChanged } from './stock';
import { writeDablakNotes, type DablakFields } from './dablak';

const voucherLineSelect = `
  id, item_id, quantity, quantity2, quantity3, notes, line_no, status, transaction_type,
  warehouse_id, to_warehouse_id, department_id, to_department_id,
  items:transactions_item_id_fkey(name, code, unit)
`;

const voucherSelect = `
  *,
  warehouses:vouchers_warehouse_id_fkey(name, code),
  to_warehouses:vouchers_to_warehouse_id_fkey(name, code),
  departments:vouchers_department_id_fkey(name, code),
  to_departments:vouchers_to_department_id_fkey(name, code),
  lines:transactions(
    ${voucherLineSelect}
  )
`;

export async function fetchVouchers(types?: TransactionType[]): Promise<Voucher[]> {
  if (types?.length === 0) return [];
  const query = supabase
    .from('vouchers')
    .select(voucherSelect)
    .order('created_at', { ascending: false });
  const { data, error } = await (types ? query.in('voucher_type', types) : query);
  if (error) throw error;
  const vouchers = (data ?? []) as unknown as Voucher[];
  return vouchers.map((v) => ({
    ...v,
    lines: [...v.lines].sort((a, b) => a.line_no - b.line_no),
  }));
}

export async function fetchVoucherById(id: string): Promise<Voucher> {
  const { data, error } = await supabase.from('vouchers').select(voucherSelect).eq('id', id).single();
  if (error) throw error;
  const voucher = data as unknown as Voucher;
  if (voucher.lines.length < 1000) return { ...voucher, lines: [...voucher.lines].sort((a,b) => a.line_no-b.line_no) };

  // PostgREST commonly caps embedded results at 1,000. Fetch all rows before editing.
  const lines: VoucherLine[] = [];
  const pageSize = 500;
  for (;;) {
    const { data: rows, error: lineError } = await supabase.from('transactions').select(voucherLineSelect)
      .eq('voucher_id',id).order('line_no').order('id').range(lines.length,lines.length+pageSize-1);
    if (lineError) throw lineError;
    const page = (rows ?? []) as unknown as VoucherLine[];
    lines.push(...page);
    if (page.length < pageSize) return { ...voucher, lines };
  }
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
