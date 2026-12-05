import { voucherTypeConfig, voucherStatusConfig } from '@/lib/voucherTypes';
import type { TransactionType, VoucherStatus } from '@/lib/supabase';

export function VoucherTypeBadge({ type }: { type: TransactionType }) {
  const cfg = voucherTypeConfig[type];
  const Icon = cfg.icon;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full ${cfg.bg} ${cfg.color}`}>
      <Icon className="w-3 h-3" />
      {cfg.label}
    </span>
  );
}

export function VoucherStatusBadge({ status }: { status: VoucherStatus }) {
  const cfg = voucherStatusConfig[status];
  return <span className={`inline-flex items-center text-xs font-medium px-2 py-1 rounded-full ${cfg.className}`}>{cfg.label}</span>;
}
