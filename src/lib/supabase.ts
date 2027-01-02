import { createClient } from '@supabase/supabase-js';
import { getStocktakeToken } from './appSessionToken';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

const dataApi = new URL('/rest/v1/', supabaseUrl);
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: {
    fetch(input, init) {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      const token = getStocktakeToken();
      if (!token || url.origin !== dataApi.origin || !url.pathname.startsWith(dataApi.pathname)) {
        return fetch(input, init);
      }
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set('x-client-info', 'dalalek-scope/1 ' + token);
      return fetch(input, { ...init, headers });
    },
  },
});

export type Warehouse = {
  id: string;
  name: string;
  code: string;
  location: string | null;
  dablak_final_storage?: boolean;
  created_at: string;
};

export type Department = {
  id: string;
  name: string;
  code: string;
  created_at: string;
};

export const dablakTypeLabels = { regular: 'عادي', carbonless: 'مكربن' } as const;
export type DablakType = keyof typeof dablakTypeLabels;
export const dablakCopyCounts = [1, 2, 3, 4] as const;
export type DablakCopyCount = (typeof dablakCopyCounts)[number];

export type Item = {
  id: string;
  name: string;
  code: string;
  unit: string;
  category: string | null;
  dablak_type?: DablakType | null;
  dablak_copy_count?: DablakCopyCount | null;
  description: string | null;
  image_url: string | null;
  file_url: string | null;
  created_at: string;
};

export type DepartmentStatement = {
  id: string;
  voucher_id?: string | null;
  transaction_number: string;
  transaction_type: TransactionType;
  item_name: string;
  item_code: string;
  item_unit: string;
  warehouse_name: string;
  quantity: number;
  date: string;
  notes: string | null;
  balance_after: number;
  direction?: 'in' | 'out';
};

export type LowStockAlert = {
  item_id: string;
  item_name: string;
  item_code: string;
  item_unit: string;
  warehouse_id: string;
  warehouse_name: string;
  balance: number;
  min_quantity: number;
  kind: 'out_of_stock' | 'low_stock';
};

export type StockLevel = {
  item_id: string;
  item_name: string;
  item_code: string;
  item_unit: string;
  warehouse_id: string;
  warehouse_name: string;
  warehouse_code: string;
  balance: number;
  min_quantity: number | null;
};

export type TransactionType = 'receipt' | 'issue' | 'return' | 'transfer_wh' | 'transfer_dept';

export type Transaction = {
  to_department_id?: string | null;
  to_departments?: Pick<Department,'name'|'code'> | null;
  id: string;
  transaction_number: string;
  transaction_type: TransactionType;
  item_id: string;
  warehouse_id: string;
  department_id: string | null;
  to_warehouse_id: string | null;
  quantity: number;
  date: string;
  notes: string | null;
  created_at: string;
  status: VoucherStatus;
  voucher_id: string;
  line_no: number;
  voucher?: {
    inventory_count_id: string | null;
    status: VoucherStatus;
    approved_at: string | null;
    cancelled_at: string | null;
    cancel_reason: string | null;
  } | null;
  // Joined fields
  items?: Pick<Item, 'name' | 'code' | 'unit'>;
  warehouses?: Pick<Warehouse, 'name' | 'code'>;
  departments?: Pick<Department, 'name' | 'code'> | null;
  to_warehouses?: Pick<Warehouse, 'name' | 'code'> | null;
};

export type VoucherStatus = 'draft' | 'approved' | 'cancelled';

export type VoucherLine = {
  quantity2?: number | null;
  quantity3?: number | null;
  transaction_type?: TransactionType;
  id: string;
  item_id: string;
  quantity: number;
  notes: string | null;
  line_no: number;
  warehouse_id?: string | null;
  to_warehouse_id?: string | null;
  department_id?: string | null;
  to_department_id?: string | null;
  status: VoucherStatus;
  items: Pick<Item, 'name' | 'code' | 'unit'> | null;
};

export type Voucher = {
  edit_revision?: number;
  inventory_count_id?: string | null;
  id: string;
  voucher_number: string;
  voucher_type: TransactionType;
  voucher_date: string;
  status: VoucherStatus;
  notes: string | null;
  warehouse_id: string | null;
  to_warehouse_id: string | null;
  department_id: string | null;
  to_department_id: string | null;
  created_at: string;
  approved_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  warehouses: Pick<Warehouse, 'name' | 'code'> | null;
  to_warehouses: Pick<Warehouse, 'name' | 'code'> | null;
  departments: Pick<Department, 'name' | 'code'> | null;
  to_departments: Pick<Department, 'name' | 'code'> | null;
  lines: VoucherLine[];
};

export type BalanceRow = {
  item_id: string;
  item_name: string;
  item_code: string;
  item_unit: string;
  warehouse_id: string;
  warehouse_name: string;
  warehouse_code: string;
  balance: number;
};

export type AppUser = {
  id: string;
  username: string;
  full_name: string;
  role: 'admin' | 'user';
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type PermissionModule = 'dashboard' | 'items' | 'warehouses' | 'departments' | 'transactions' | 'transfers' | 'balances' | 'inventory_counts' | 'item_movements' | 'reports' | 'users' | 'settings' | 'audit_log';

export type UserPermission = {
  id: string;
  user_id: string;
  module: PermissionModule;
  can_view: boolean;
  can_add: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_print: boolean;
  can_approve: boolean;
  can_cancel: boolean;
  can_export: boolean;
  can_edit_approved: boolean;
};

export type TransactionTypePermission = {
  id: string;
  user_id: string;
  transaction_type: TransactionType;
  can_view: boolean;
  can_add: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_print: boolean;
  created_at: string;
};

export type AuditLogEntry = {
  id: string;
  user_name: string | null;
  action: string;
  module: string;
  record_id: string | null;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  description: string | null;
  created_at: string;
};
