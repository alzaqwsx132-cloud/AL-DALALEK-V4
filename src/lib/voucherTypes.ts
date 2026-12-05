import { TrendingUp, TrendingDown, Undo2, ArrowRightLeft, Building2 } from 'lucide-react';
import type { TransactionType, VoucherStatus } from './supabase';

export const transactionTypes: TransactionType[] = ['receipt', 'issue', 'return', 'transfer_wh', 'transfer_dept'];

export const voucherTypeConfig: Record<TransactionType, { label: string; icon: typeof TrendingUp; color: string; bg: string; desc: string }> = {
  receipt: { label: 'استلام', icon: TrendingUp, color: 'text-emerald-600 dark:text-emerald-300', bg: 'bg-emerald-50 dark:bg-emerald-950/50', desc: 'إدخال للمخزن' },
  issue: { label: 'صرف', icon: TrendingDown, color: 'text-red-600 dark:text-red-300', bg: 'bg-red-50 dark:bg-red-950/50', desc: 'تسليم للقسم' },
  return: { label: 'استرجاع', icon: Undo2, color: 'text-blue-600 dark:text-blue-300', bg: 'bg-blue-50 dark:bg-blue-950/50', desc: 'من القسم للمخزن' },
  transfer_wh: { label: 'تحويل مستودعات', icon: ArrowRightLeft, color: 'text-orange-600 dark:text-orange-300', bg: 'bg-orange-50 dark:bg-orange-950/50', desc: 'بين المستودعات' },
  transfer_dept: { label: 'تحويل أقسام', icon: Building2, color: 'text-violet-600 dark:text-violet-300', bg: 'bg-violet-50 dark:bg-violet-950/50', desc: 'بين الأقسام' },
};

export const voucherStatusConfig: Record<VoucherStatus, { label: string; className: string }> = {
  draft: { label: 'مسودة', className: 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300' },
  approved: { label: 'معتمد', className: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300' },
  cancelled: { label: 'ملغى', className: 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300' },
};
