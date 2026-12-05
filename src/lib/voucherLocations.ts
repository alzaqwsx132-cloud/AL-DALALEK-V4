import type { TransactionType, Voucher } from './supabase';

type VoucherLocation = Pick<Voucher, 'warehouses' | 'departments' | 'to_warehouses' | 'to_departments'>;

export function voucherLocations(type: TransactionType, record: VoucherLocation) {
  switch (type) {
    case 'receipt':
      return { from: null, to: record.warehouses?.name };
    case 'issue':
      return { from: record.warehouses?.name, to: record.departments?.name };
    case 'return':
      return { from: record.departments?.name, to: record.warehouses?.name };
    case 'transfer_wh':
      return { from: record.warehouses?.name, to: record.to_warehouses?.name };
    case 'transfer_dept':
      return { from: record.departments?.name, to: record.to_departments?.name };
  }
}
