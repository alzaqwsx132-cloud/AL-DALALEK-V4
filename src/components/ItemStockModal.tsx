import { useEffect, useState } from 'react';
import { describeDatabaseError, logAudit } from '@/lib/database';
import { fetchItemStockLevels, setStockThreshold } from '@/lib/stock';
import type { Item, StockLevel } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import Modal from '@/components/Modal';

type Props = {
  item: Item;
  onClose: () => void;
};

const inputClass = 'w-24 px-2 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-500/30 text-sm bg-white dark:bg-slate-700 dark:text-slate-100';

export default function ItemStockModal({ item, onClose }: Props) {
  const { user, hasPermission } = useAuth();
  const { show } = useToast();
  const canEdit = hasPermission('items', 'edit');
  const [levels, setLevels] = useState<StockLevel[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const rows = await fetchItemStockLevels(item.id);
        setLevels(rows);
        setDrafts(Object.fromEntries(rows.map((r) => [r.warehouse_id, r.min_quantity === null ? '' : String(r.min_quantity)])));
      } catch (error: unknown) {
        show(describeDatabaseError(error), 'error');
        onClose();
      } finally {
        setLoading(false);
      }
    })();
  }, [item.id, onClose, show]);

  const changedRows = levels.filter((level) => {
    const draft = drafts[level.warehouse_id] ?? '';
    const current = level.min_quantity === null ? '' : String(level.min_quantity);
    return draft.trim() !== current && !(draft.trim() === '' && current === '');
  });

  const handleSave = async () => {
    if (!canEdit) return;
    if (!user) { show('انتهت جلسة تسجيل الدخول', 'error'); return; }
    const parsed = changedRows.map((level) => {
      const raw = (drafts[level.warehouse_id] ?? '').trim();
      return { level, value: raw === '' ? 0 : Number(raw) };
    });
    if (parsed.some(({ value }) => !Number.isFinite(value) || value < 0)) {
      show('حد التنبيه يجب أن يكون رقماً صفر أو أكبر', 'error');
      return;
    }
    setSaving(true);
    const saved: { warehouseId: string; previous: number }[] = [];
    try {
      for (const { level, value } of parsed) {
        await setStockThreshold(user.id, item.id, level.warehouse_id, value);
        saved.push({ warehouseId: level.warehouse_id, previous: level.min_quantity ?? 0 });
      }
      if (parsed.length > 0) {
        await logAudit('update', 'items', `تعديل حدود التنبيه للصنف ${item.name}`, user.username, item.id);
      }
      setLevels((current) => current.map((level) => {
        const match = parsed.find((p) => p.level.warehouse_id === level.warehouse_id);
        return match ? { ...level, min_quantity: match.value } : level;
      }));
      show(parsed.length > 0 ? 'تم حفظ حدود التنبيه' : 'لا توجد تغييرات لحفظها');
    } catch (error: unknown) {
      if (saved.length > 0) {
        for (const row of saved) {
          try { await setStockThreshold(user.id, item.id, row.warehouseId, row.previous); } catch { /* best effort rollback */ }
        }
        show(`${describeDatabaseError(error)} — حاول النظام التراجع عن التغييرات المحفوظة.`, 'error');
      } else {
        show(describeDatabaseError(error), 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  const footer = (
    <>
      {canEdit && (
        <button onClick={handleSave} disabled={saving || loading || changedRows.length === 0} className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm disabled:opacity-50">
          {saving ? 'جاري الحفظ...' : 'حفظ الحدود'}
        </button>
      )}
      <button onClick={onClose} className="px-4 py-2 bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200 rounded-lg text-sm">إغلاق</button>
    </>
  );

  return (
    <Modal open onClose={onClose} title={`الكميات — ${item.name}`} footer={footer}>
      <div className="py-2">
        {loading ? (
          <p className="text-sm text-gray-400 dark:text-slate-500 text-center py-4">جاري التحميل...</p>
        ) : levels.length === 0 ? (
          <p className="text-sm text-gray-400 dark:text-slate-500 text-center py-4">لا توجد مستودعات مسجلة</p>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="bg-gray-50 dark:bg-slate-700/50 border-b border-gray-100 dark:border-slate-700">
                <th className="px-3 py-2 text-right text-xs font-semibold text-gray-500 dark:text-slate-400">المستودع</th>
                <th className="px-3 py-2 text-right text-xs font-semibold text-gray-500 dark:text-slate-400">الرصيد</th>
                <th className="px-3 py-2 text-right text-xs font-semibold text-gray-500 dark:text-slate-400">حد التنبيه</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-slate-700">
              {levels.map((level) => {
                const low = level.min_quantity !== null && level.min_quantity > 0 && level.balance <= level.min_quantity;
                return (
                  <tr key={level.warehouse_id}>
                    <td className="px-3 py-2 text-sm font-medium text-gray-700 dark:text-slate-300">{level.warehouse_name}</td>
                    <td className="px-3 py-2">
                      <span className={`text-sm font-bold px-2 py-0.5 rounded-full ${level.balance > 0 ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300' : 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300'}`}>
                        {level.balance.toLocaleString('ar-u-nu-latn')} {item.unit}
                      </span>
                      {low && <span className="mr-2 text-[10px] font-medium text-amber-700 dark:text-amber-300">منخفض</span>}
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min="0"
                        step="0.001"
                        disabled={!canEdit}
                        placeholder="بدون"
                        value={drafts[level.warehouse_id] ?? ''}
                        onChange={(e) => setDrafts({ ...drafts, [level.warehouse_id]: e.target.value })}
                        className={inputClass}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="text-xs text-gray-400 dark:text-slate-500 mt-3">عند وصول رصيد المستودع إلى حد التنبيه أو أقل منه يظهر تنبيه في لوحة التحكم</p>
      </div>
    </Modal>
  );
}
