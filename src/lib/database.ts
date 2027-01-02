import { readDablakNotes } from './dablak';
import { getStocktakeToken, stocktakeRpc } from './stocktakeAccount';
import { supabase } from './supabase';
import { inventorySessionsEnabled } from './inventorySession';
import type { Warehouse, Department, Item, Transaction, TransactionType, DepartmentStatement, AppUser, UserPermission, AuditLogEntry, TransactionTypePermission } from './supabase';

export function describeDatabaseError(error: unknown): string {
  console.error('Database operation failed:', error);
  const err = error as { code?: string; message?: string } | null;
  const code = err?.code ?? '';
  const message = (err?.message ?? '').toLowerCase();
  if (code === '42501' || message.includes('row-level security') || message.includes('permission denied')) {
    return 'ليس لديك صلاحية تنفيذ هذه العملية';
  }
  if (code === '23505' || message.includes('duplicate key')) return 'البيانات مكررة ولا يمكن حفظها مرة أخرى';
  if (code === '23503') return 'تعذر الحفظ لارتباط البيانات بسجلات أخرى';
  if (code === '23514' || message.includes('violates check constraint')) return 'إحدى القيم المدخلة غير مسموح بها';
  if (code === 'P0001' && err?.message) return err.message;
  if (message.includes('jwt') || code === 'PGRST301') return 'انتهت جلسة تسجيل الدخول';
  return 'تعذر الحفظ بسبب مشكلة في قاعدة البيانات';
}

// ---- Warehouses ----

export async function fetchWarehouses(): Promise<Warehouse[]> {
  const { data, error } = await supabase
    .from('warehouses')
    .select('*')
    .order('name');
  if (error) throw error;
  return data ?? [];
}

export async function createWarehouse(w: Omit<Warehouse, 'id' | 'created_at' | 'code'> & { code?: string }): Promise<Warehouse> {
  const { data, error } = await supabase
    .from('warehouses')
    .insert({
      ...w,
      code: w.code || undefined,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateWarehouse(id: string, updates: Partial<Omit<Warehouse, 'id' | 'created_at'>>): Promise<Warehouse> {
  const { data, error } = await supabase
    .from('warehouses')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteWarehouse(id: string): Promise<void> {
  const { error } = await supabase
    .from('warehouses')
    .delete()
    .eq('id', id);
  if (error) throw error;
}

// ---- Departments ----

export async function fetchDepartments(): Promise<Department[]> {
  const { data, error } = await supabase
    .from('departments')
    .select('*')
    .order('name');
  if (error) throw error;
  return data ?? [];
}

export async function createDepartment(d: Omit<Department, 'id' | 'created_at' | 'code'> & { code?: string }): Promise<Department> {
  const { data, error } = await supabase
    .from('departments')
    .insert({
      ...d,
      code: d.code || undefined,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateDepartment(id: string, updates: Partial<Omit<Department, 'id' | 'created_at'>>): Promise<Department> {
  const { data, error } = await supabase
    .from('departments')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteDepartment(id: string): Promise<void> {
  const { error } = await supabase
    .from('departments')
    .delete()
    .eq('id', id);
  if (error) throw error;
}

// ---- Items ----

export async function fetchItems(): Promise<Item[]> {
  const { data, error } = await supabase
    .from('items')
    .select('*')
    .order('name');
  if (error) throw error;
  return data ?? [];
}

export async function createItem(item: Omit<Item, 'id' | 'created_at' | 'code'> & { code?: string }): Promise<Item> {
  const { data, error } = await supabase
    .from('items')
    .insert({
      ...item,
      code: item.code || undefined,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateItem(id: string, updates: Partial<Omit<Item, 'id' | 'created_at'>>): Promise<Item> {
  const { data, error } = await supabase
    .from('items')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteItem(id: string): Promise<void> {
  const { error } = await supabase
    .from('items')
    .delete()
    .eq('id', id);
  if (error) throw error;
}

// ---- Transactions ----

export async function fetchTransactions(types: TransactionType[]): Promise<Transaction[]> {
  if (!types.length) return [];
  const { data, error } = await supabase
    .from('transactions')
    .select(`
      *,
      items:transactions_item_id_fkey(name, code, unit),
      warehouses:transactions_warehouse_id_fkey(name, code),
      departments:transactions_department_id_fkey(name, code),
      to_warehouses:transactions_to_warehouse_id_fkey(name, code),
      to_departments:transactions_to_department_id_fkey(name, code)
    `)
    .in('transaction_type', types)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as Transaction[];
}

// Monthly reports only request approved movements for the selected month.
export async function fetchMonthlyTransactions(types: TransactionType[], month: string) {
  if (!types.length) return [];
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('اختر شهرًا صحيحًا');
  const [year, m] = month.split('-').map(Number);
  const nextMonth = m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, '0')}`;
  type MonthlyTransaction = Pick<Transaction, 'id' | 'transaction_number' | 'transaction_type' | 'quantity' | 'date' | 'item_id' | 'items' | 'warehouses' | 'departments'>;
  const rows: MonthlyTransaction[] = [];
  let size = 250;
  for (;;) {
    const { data, error } = await supabase.from('transactions')
      .select('id,transaction_number,transaction_type,quantity,date,item_id,items:transactions_item_id_fkey(name,code,unit),warehouses:transactions_warehouse_id_fkey(name,code),departments:transactions_department_id_fkey(name,code)')
      .in('transaction_type', types).eq('status', 'approved')
      .gte('date', month + '-01').lt('date', nextMonth + '-01')
      .order('created_at', { ascending: false }).order('id')
      .range(rows.length, rows.length + size - 1);
    if (error) {
      if ((error.code === '57014' || /statement timeout|timed out/i.test(error.message ?? '')) && size > 10) {
        size = Math.max(10, Math.floor(size / 2)); continue;
      }
      throw error;
    }
    const page = (data ?? []) as unknown as MonthlyTransaction[];
    rows.push(...page);
    if (page.length < size) return rows;
  }
}

// ---- Item Image Upload ----

export async function uploadItemImage(file: File): Promise<string> {
  const ext = file.name.split('.').pop() ?? 'jpg';
  const fileName = `${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage
    .from('item-images')
    .upload(fileName, file, { cacheControl: '3600', upsert: false });
  if (error) throw error;
  const { data } = supabase.storage.from('item-images').getPublicUrl(fileName);
  return data.publicUrl;
}

export async function signItemAttachments(urls: string[]): Promise<Record<string, string>> {
  if (!inventorySessionsEnabled) return {};
  const files = new Map<string, string>();
  const prefix = '/storage/v1/object/public/item-images/';
  const origin = new URL(import.meta.env.VITE_SUPABASE_URL).origin;
  for (const url of urls) {
    try {
      const parsed = new URL(url);
      if (parsed.origin === origin && parsed.pathname.startsWith(prefix)) {
        files.set(url, decodeURIComponent(parsed.pathname.slice(prefix.length)));
      }
    } catch { /* Keep externally hosted attachments on their existing URLs. */ }
  }
  if (files.size === 0) return {};
  const { data, error } = await supabase.storage.from('item-images').createSignedUrls([...new Set(files.values())], 900);
  if (error) throw error;
  const access = new Map((data ?? []).map(entry => [entry.path, entry.signedUrl]));
  return Object.fromEntries([...files].map(([url, path]) => [url, access.get(path) ?? url]));
}

export async function deleteItemImage(url: string): Promise<void> {
  const path = url.split('/item-images/').pop();
  if (!path) return;
  await supabase.storage.from('item-images').remove([path]);
}

// ---- Department Statement (كشف حساب القسم) ----

export async function fetchDepartmentStatement(departmentId: string, types: TransactionType[]): Promise<DepartmentStatement[]> {
  if (!types.length) return [];
  type RawStatementRow = {
    id: string;
    transaction_number: string;
    voucher_id: string | null;
    transaction_type: TransactionType;
    item_id: string;
    department_id: string | null;
    to_department_id: string | null;
    warehouse_id: string | null;
    quantity: number;
    date: string;
    notes: string | null;
    items: { name: string; code: string; unit: string } | null;
    warehouses: { name: string } | null;
  };
  const rows: RawStatementRow[] = [];
  let size = 250;
  for (;;) {
    const { data, error } = await supabase
      .from('transactions')
      .select(`
        id,
        transaction_number,
        voucher_id,
        transaction_type,
        item_id,
        department_id,
        to_department_id,
        warehouse_id,
        quantity,
        date,
        notes,
        items:transactions_item_id_fkey(name, code, unit),
        warehouses:transactions_warehouse_id_fkey(name, code)
      `)
      .or(`department_id.eq.${departmentId},to_department_id.eq.${departmentId}`)
      .in('transaction_type', types)
      .eq('status', 'approved')
      .order('date', { ascending: true })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(rows.length, rows.length + size - 1);
    if (error) {
      if ((error.code === '57014' || /statement timeout|timed out/i.test(error.message ?? '')) && size > 10) {
        size = Math.max(10, Math.floor(size / 2));
        continue;
      }
      throw error;
    }
    const page = (data ?? []) as unknown as RawStatementRow[];
    rows.push(...page);
    if (page.length < size) break;
  }

  const balanceByItem = new Map<string, number>();
  const statements: DepartmentStatement[] = [];

  for (const r of rows) {
    const quantity = Number(r.quantity);
    const isSource = r.department_id === departmentId;
    const isDestination = r.to_department_id === departmentId;
    let delta = 0;
    let direction: 'in' | 'out' | undefined;
    if (r.transaction_type === 'issue') {
      delta = quantity;
      direction = 'in';
    } else if (r.transaction_type === 'return') {
      delta = -quantity;
      direction = 'out';
    } else if (r.transaction_type === 'transfer_dept') {
      if (isSource && !isDestination) { delta = -quantity; direction = 'out'; }
      else if (isDestination && !isSource) { delta = quantity; direction = 'in'; }
    }
    const currentBal = balanceByItem.get(r.item_id) ?? 0;
    const newBal = currentBal + delta;
    balanceByItem.set(r.item_id, newBal);

    statements.push({
      id: r.id,
      transaction_number: r.transaction_number,
      voucher_id: r.voucher_id,
      transaction_type: r.transaction_type,
      item_name: r.items?.name ?? '—',
      item_code: r.items?.code ?? '',
      item_unit: r.items?.unit ?? '',
      warehouse_name: r.warehouses?.name ?? '—',
      quantity,
      date: r.date,
      notes: readDablakNotes(r.notes).notes,
      balance_after: newBal,
      direction,
    });
  }

  return statements;
}

// ---- Users ----

export async function fetchUsers(actorId: string): Promise<AppUser[]> {
  const { data, error } = await supabase.rpc('list_users', inventorySessionsEnabled ? {} : { p_actor_id: actorId });
  if (error) throw error;
  return Array.isArray(data) ? (data as AppUser[]) : [];
}

function canEditStocktakeAccount() {
  return !inventorySessionsEnabled && !!getStocktakeToken();
}

export async function createUser(actorId: string, username: string, fullName: string, password: string, role: 'admin' | 'user'): Promise<string> {
  if (canEditStocktakeAccount()) {
    return stocktakeRpc<string>('edit_stocktake_app_account', { p_operation: 'create',
      p_args: { p_username: username, p_full_name: fullName, p_password: password, p_role: role } });
  }
  const { data, error } = await supabase.rpc('create_user', {
    ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }),
    p_username: username,
    p_full_name: fullName,
    p_password: password,
    p_role: role,
  });
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('فشل إنشاء المستخدم');
  return data;
}

export async function updateUser(actorId: string, id: string, updates: Partial<Pick<AppUser, 'full_name' | 'role' | 'is_active'>>): Promise<void> {
  if (canEditStocktakeAccount()) {
    await stocktakeRpc('edit_stocktake_app_account', { p_operation: 'update',
      p_args: { p_id: id, p_full_name: updates.full_name, p_role: updates.role, p_is_active: updates.is_active } });
    return;
  }
  const { error } = await supabase.rpc('update_user', {
    ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }),
    p_id: id,
    p_full_name: updates.full_name ?? null,
    p_role: updates.role ?? null,
    p_is_active: updates.is_active ?? null,
  });
  if (error) throw error;
}

export async function deleteUser(actorId: string, id: string): Promise<void> {
  if (canEditStocktakeAccount()) {
    await stocktakeRpc('edit_stocktake_app_account', { p_operation: 'delete', p_args: { p_id: id } });
    return;
  }
  const { error } = await supabase.rpc('delete_user', { ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }), p_id: id });
  if (error) throw error;
}

export async function resetUserPassword(actorId: string, id: string, newPassword: string): Promise<void> {
  if (canEditStocktakeAccount()) {
    await stocktakeRpc('edit_stocktake_app_account', { p_operation: 'reset', p_args: { p_id: id, p_password: newPassword } });
    return;
  }
  const { error } = await supabase.rpc('reset_user_password', { ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }), p_id: id, p_password: newPassword });
  if (error) throw error;
}

// ---- Permissions ----

export async function fetchUserPermissions(userId: string): Promise<UserPermission[]> {
  const { data, error } = await supabase
    .from('user_permissions')
    .select('*')
    .eq('user_id', userId);
  if (error) throw error;
  return data ?? [];
}

export async function updateUserPermission(actorId: string, id: string, updates: Partial<Omit<UserPermission, 'id' | 'user_id' | 'module' | 'created_at'>>): Promise<void> {
  const { error } = await supabase.rpc('set_user_permission', {
    ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }),
    p_id: id,
    p_updates: updates,
  });
  if (error) throw error;
}

export async function ensureUserPermissions(actorId: string, userId: string): Promise<void> {
  const { error } = await supabase.rpc('ensure_user_permissions', { ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }), p_user_id: userId });
  if (error) throw error;
}

// ---- Audit Log ----

export async function fetchAuditLog(_actorId: string, limit = 200): Promise<AuditLogEntry[]> {
  if (!inventorySessionsEnabled) return stocktakeRpc<AuditLogEntry[]>('app_scoped_audit_log', { p_limit: limit });
  const { data, error } = await supabase.rpc('list_audit_log', { p_limit: limit });
  if (error) throw error;
  return Array.isArray(data) ? (data as AuditLogEntry[]) : [];
}

function reportAuditFailure(error: unknown): void {
  console.error('تعذر حفظ سجل التدقيق', error);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('dalalek-operation-error', {
      detail: 'تعذر حفظ سجل التدقيق. العملية تمت لكن أثر التدقيق لم يُسجل.',
    }));
  }
}

export async function logAudit(action: string, module: string, description: string, userName?: string, recordId?: string, oldData?: Record<string, unknown>, newData?: Record<string, unknown>): Promise<void> {
  if (inventorySessionsEnabled) {
    const { error } = await supabase.rpc('record_section_audit', {
      p_action: action, p_module: module, p_description: description,
      p_record_id: recordId ?? null, p_before: oldData ?? null, p_after: newData ?? null,
    });
    if (error) reportAuditFailure(error);
    return;
  }
  const { error } = await supabase.from('audit_log').insert({
    user_name: userName ?? null,
    action,
    module,
    record_id: recordId ?? null,
    old_data: oldData ?? null,
    new_data: newData ?? null,
    description,
  });
  if (error) reportAuditFailure(error);
}

// ---- Item File Upload ----

export async function uploadItemFile(file: File): Promise<string> {
  const ext = file.name.split('.').pop() ?? 'bin';
  const fileName = `${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage
    .from('item-images')
    .upload(fileName, file, { cacheControl: '3600', upsert: false });
  if (error) throw error;
  const { data } = supabase.storage.from('item-images').getPublicUrl(fileName);
  return data.publicUrl;
}

// ---- Transaction Type Permissions ----

export async function fetchTransactionTypePermissions(userId: string): Promise<TransactionTypePermission[]> {
  const { data, error } = await supabase
    .from('transaction_type_permissions')
    .select('*')
    .eq('user_id', userId)
    .order('transaction_type');
  if (error) throw error;
  return data ?? [];
}

export async function ensureTransactionTypePermissions(actorId: string, userId: string): Promise<TransactionTypePermission[]> {
  const { error } = await supabase.rpc('ensure_transaction_type_permissions', { ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }), p_user_id: userId });
  if (error) throw error;
  return fetchTransactionTypePermissions(userId);
}

export async function updateTransactionTypePermission(
  actorId: string,
  id: string,
  updates: Partial<Pick<TransactionTypePermission, 'can_view' | 'can_add' | 'can_edit' | 'can_delete' | 'can_print'>>,
): Promise<void> {
  const { error } = await supabase.rpc('set_transaction_type_permission', {
    ...(inventorySessionsEnabled ? {} : { p_actor_id: actorId }),
    p_id: id,
    p_updates: updates,
  });
  if (error) throw error;
}
