import { useCallback, useMemo, useRef, useState } from 'react';
import { FileText, Layers, Plus, Search, Trash2, Save, X } from 'lucide-react';
import { describeDatabaseError, logAudit } from '@/lib/database';
import { createVoucher, editVoucher, ensureDablakIssueGuard, ensureDablakBulkReady, fetchDablakForMovement, hasHistoricalVoucherFractions, type VoucherLineInput } from '@/lib/vouchers';
import { inventorySessionsEnabled } from '@/lib/inventorySession';
import { isPositiveInteger } from '@/lib/quantity';
import { dablakFields, dablakNumberKey, emptyDablak, readDablakNotes, validateDablak, type DablakFields } from '@/lib/dablak';
import { transactionTypes, voucherTypeConfig } from '@/lib/voucherTypes';
import type { TransactionType, Item, Warehouse, Department, Voucher } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import Modal from '@/components/Modal';
import DablakBulkPanel, { DablakPreview } from '@/components/DablakBulkPanel';
import { fetchDablakHistoryForBatch } from '@/lib/dablakHistory';
import { dablakRoute, effectiveVoucherLocations, recordedBundleAtRoute, resolveDablakBatchFromHistory } from '@/lib/dablakLookup';
import DablakNumberLookup from '@/components/DablakNumberLookup';
import DablakIssuePicker from '@/components/DablakIssuePicker';
import { prepareBulkVoucherLines, requireBulkDablakQuantity, validateDablakBatch, type DablakBatch } from '@/lib/dablakBulk';

type FormData = {
  transaction_type: TransactionType;
  warehouse_id: string;
  to_warehouse_id: string;
  department_id: string;
  to_department_id: string;
  date: string;
  notes: string;
};

type LineData = DablakFields & {
  rowId: string;
  item_id: string;
  quantity: string;
  previousLineId?: string;
  serialSource?: string | null;
  notes: string;
};

const newLine = (): LineData => ({ ...emptyDablak, rowId: crypto.randomUUID(), item_id: '', quantity: '', notes: '' });
const bulkTitles: Record<TransactionType, string> = {
  receipt: 'إدخال دبالك بالجملة',
  issue: 'صرف دبالك بالجملة',
  return: 'استرجاع دبالك بالجملة',
  transfer_wh: 'تحويل دبالك بالجملة بين المستودعات',
  transfer_dept: 'تحويل دبالك بالجملة بين الأقسام',
};

function bulkLocations(form: FormData) {
  switch (form.transaction_type) {
    case 'receipt': return { source: null, destination: form.warehouse_id };
    case 'issue': return { source: form.warehouse_id, destination: form.department_id };
    case 'return': return { source: form.department_id, destination: form.warehouse_id };
    case 'transfer_wh': return { source: form.warehouse_id, destination: form.to_warehouse_id };
    case 'transfer_dept': return { source: form.department_id, destination: form.to_department_id };
  }
}

const today = () => new Date().toISOString().slice(0, 10);

const inputClass = 'voucher-v3-input w-full rounded-lg border border-blue-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white px-3 py-2 text-sm';
const headClass = 'border-l border-blue-200 dark:border-slate-600 px-3 py-2.5 text-right text-xs font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap';
const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-bold disabled:opacity-50 disabled:cursor-not-allowed';
type Props = {
  items: Item[];
  warehouses: Warehouse[];
  departments: Department[];
  onClose: () => void;
  onSaved: () => void;
  voucher?: Voucher | null;
};

export default function VoucherFormModal({ items, warehouses, departments, onClose, onSaved, voucher }: Props) {
  const { user, hasPermission, hasTransactionTypePermission } = useAuth();
  const { show } = useToast();
  const allowedTypes = voucher ? [voucher.voucher_type] : transactionTypes.filter((type) => hasTransactionTypePermission(type, 'add'));
  const canApprove = hasPermission('transactions', 'approve');
  const viewTypes = transactionTypes.filter(type => hasTransactionTypePermission(type, 'view')).join(',');
  const storedLines = useMemo(() => new Map(voucher?.lines.map(line => [line.id, line])), [voucher]);

  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState<FormData>({
    transaction_type: allowedTypes[0],
    warehouse_id: voucher?.warehouse_id ?? '',
    to_warehouse_id: voucher?.to_warehouse_id ?? '',
    department_id: voucher?.department_id ?? '',
    to_department_id: voucher?.to_department_id ?? '',
    date: voucher?.voucher_date ?? today(),
    notes: voucher?.notes ?? '',
  });
  const [lines, setLines] = useState<LineData[]>(() => (voucher
    ? voucher.lines.map((line) => {
      const { notes, dablak } = readDablakNotes(line.notes);
      return {
        ...(dablak ?? emptyDablak),
        rowId: line.id,
        item_id: line.item_id,
        quantity: String(line.quantity),
        previousLineId: line.id,
        serialSource: dablakRoute(voucher.voucher_type, {
          warehouse_id: line.warehouse_id ?? voucher.warehouse_id,
          to_warehouse_id: line.to_warehouse_id ?? voucher.to_warehouse_id,
          department_id: line.department_id ?? voucher.department_id,
          to_department_id: line.to_department_id ?? voucher.to_department_id,
        }).from,
        notes: notes ?? '',
      };
    })
    : [newLine()]));
  const editRequest = useRef({ fingerprint: '', id: '' });
  const historicalFraction = hasHistoricalVoucherFractions(voucher);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [itemSearch, setItemSearch] = useState('');
  const [preview, setPreview] = useState(false);
  const [bulkOpen,setBulkOpen]=useState(false);
  const [batches,setBatches]=useState<DablakBatch[]>([]);
  const [linePage,setLinePage]=useState(0);
  const pageSize=50;
  const replacedRowIds = new Set(batches.flatMap(batch => batch.replacedRowIds));
  const visibleRows = lines.map((line, index) => ({ line, index })).filter(({ line }) => !replacedRowIds.has(line.rowId));
  const activeLinePage = Math.min(linePage, Math.max(0, Math.ceil(visibleRows.length / pageSize) - 1));
  const materialLines = visibleRows.map(({ line }) => line).filter(line =>
    !batches.length || line.item_id || line.quantity || line.notes || dablakFields.some(({ key }) => line[key]),
  );
  const bulkQuantity=batches.reduce((sum,batch)=>sum+batch.bundles.length,0);
  const { source, destination } = bulkLocations(form);
  const receipt = form.transaction_type === 'receipt';
  const isTransfer = form.transaction_type === 'transfer_wh' || form.transaction_type === 'transfer_dept';
  const canPickBulk = Boolean(destination && (receipt || source) && (!isTransfer || source !== destination));
  const lockBulkLocations = saving || bulkOpen || batches.length > 0;

  const updateLine = (index: number, updates: Partial<LineData>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...updates } : line)));

  const locationsFor = (line: LineData) => effectiveVoucherLocations(form, voucher, storedLines.get(line.rowId));

  const onSerialResolved = useCallback((rowId: string, number: string, itemId: string, sourceKey: string, fields: DablakFields) => {
    setLines(current => current.map(line =>
      line.rowId === rowId && line.item_id === itemId && line.dablakNumber === number
        ? { ...line, ...fields, quantity: '1', serialSource: sourceKey }
        : line,
    ));
  }, []);

  const finalWarehouseIds = new Set(warehouses.filter(warehouse =>
    ('dablak_final_storage' in warehouse && warehouse.dablak_final_storage === true) ||
    /^(?:مستودع )?المنتهي والمفقود$/.test(warehouse.name.trim().replace(/\s+/g, ' ')),
  ).map(warehouse => warehouse.id));
  const blockedDeparture = (warehouseId: string | null) =>
    (form.transaction_type === 'issue' || form.transaction_type === 'transfer_wh') &&
    !!warehouseId && finalWarehouseIds.has(warehouseId);
  const finalStorageError = 'لا يمكن صرف الدبلك أو تحويله من مستودع المنتهي والمفقود.';

  const validate = (): string | null => {
    if (historicalFraction) return 'يحتوي السند على كمية تاريخية كسرية؛ تعذر تعديله حفاظًا على القيم الأصلية.';
    const type = form.transaction_type;
    if (bulkOpen) return 'أضف الدفعة المعروضة إلى السند أو أغلق لوحة الدبالك بالجملة.';
    if (!materialLines.length && !batches.length) return 'أضف مادة واحدة على الأقل.';
    if (batches.length && blockedDeparture(form.warehouse_id)) return finalStorageError;
    if (batches.length && !canPickBulk) return 'اختر موقع الدفعة والموقع المستلم حسب نوع السند.';
    for (const [index, line] of materialLines.entries()) {
      const locations = locationsFor(line);
      if (line.dablakNumber.trim() && blockedDeparture(locations.warehouse_id)) return finalStorageError;
      const { from, to } = dablakRoute(type, locations);
      if (!line.item_id) return `اختر المادة في السطر ${index + 1}`;
      if (!to || (type !== 'receipt' && !from)) return `حدد المواقع المطلوبة للسطر ${index + 1}`;
      if (isTransfer && from === to) return 'اختر مصدرًا ووجهة مختلفين للتحويل.';
      if (!isPositiveInteger(line.quantity)) return 'كمية السند يجب أن تكون عددًا صحيحًا موجبًا بلا كسور';
      if (type !== 'receipt' && line.dablakNumber.trim() && (line.serialSource !== from || !line.serialFrom || !line.serialTo)) {
        return `انتظر جلب تسلسل الدبلك الصحيح في السطر ${index + 1} أو راجع الرقم والمصدر.`;
      }
      const error = validateDablak(line, Number(line.quantity));
      if (error) return `السطر ${index + 1} — ${error}`;
    }
    if (batches.length || materialLines.some(line => line.dablakNumber.trim())) {
      const byItem = new Map<string,DablakFields[]>();
      for (const batch of batches) {
        const picked = byItem.get(batch.itemId) ?? [];
        for (const bundle of batch.bundles) picked.push(bundle);
        byItem.set(batch.itemId, picked);
      }
      for (const line of materialLines.filter(row=>row.dablakNumber.trim())) {
        const picked=byItem.get(line.item_id) ?? [];
        picked.push(line); byItem.set(line.item_id,picked);
      }
      try {
        for (const batch of batches) requireBulkDablakQuantity(batch.bundles.length);
        for (const bundles of byItem.values()) validateDablakBatch(bundles);
      }
      catch (error) { return error instanceof Error?error.message:'بيانات الدفعة غير صالحة.'; }
    }
    return null;
  };

  const save = async (approve: boolean) => {
    if (!voucher && approve && !canApprove) return;
    const error = validate();
    if (error) { show(error, 'error'); return; }
    if (!user) { show('انتهت جلسة تسجيل الدخول', 'error'); return; }
    if (!voucher && !hasTransactionTypePermission(form.transaction_type, 'add')) { show('لا تملك الصلاحية لتنفيذ هذه العملية', 'error'); return; }
    if (voucher && (voucher.status === 'cancelled' || !hasTransactionTypePermission(voucher.voucher_type, 'edit') || !hasPermission('transactions', 'edit') || (voucher.status === 'approved' && !hasPermission('transactions','edit_approved')))) { show('لا تملك صلاحية تعديل هذا السند', 'error'); return; }
    if (voucher && !reason.trim()) { show('اكتب سبب التعديل', 'error'); return; }

    const lineInputs: VoucherLineInput[] = materialLines.map(line => {
      const location = locationsFor(line);
      return {
        itemId: line.item_id,
        warehouseId: location.warehouse_id || null,
        toWarehouseId: location.to_warehouse_id || null,
        departmentId: location.department_id || null,
        toDepartmentId: location.to_department_id || null,
        quantity: Number(line.quantity),
        previousLineId: line.previousLineId,
        dablak: line,
        notes: line.notes.trim() || null,
      };
    });

    const linesById = new Map(lines.map(line => [line.rowId, line]));
    for (const batch of batches) {
      const replaced = batch.replacedRowIds.map(rowId => linesById.get(rowId)).filter(line => line !== undefined);
      for (const input of prepareBulkVoucherLines(batch, replaced)) lineInputs.push(input);
    }

    setSaving(true);
    try {
      if (form.transaction_type === 'issue' && lineInputs.some(line => line.dablak?.dablakNumber.trim())) {
        await ensureDablakIssueGuard();
      }
      if (batches.length) {
        try { await ensureDablakBulkReady(); }
        catch(error) { show(error instanceof Error?error.message:'ترحيل الدبالك غير متاح.','error'); return; }
      }
      if (voucher) {
        const fingerprint = JSON.stringify([form,lineInputs,reason.trim()]);
        if (editRequest.current.fingerprint !== fingerprint) editRequest.current = { fingerprint, id: crypto.randomUUID() };
        await editVoucher({
          expectedRevision: voucher.edit_revision ?? 0,
          requestId: editRequest.current.id,
          userId: user.id,
          voucherId: voucher.id,
          warehouseId: form.warehouse_id || null,
          toWarehouseId: form.to_warehouse_id || null,
          departmentId: form.department_id || null,
          toDepartmentId: form.to_department_id || null,
          notes: form.notes.trim() || null,
          lines: lineInputs,
          reason: reason.trim(),
        });
        show('تم حفظ التعديل وتحديث الأرصدة');
        onSaved();
        return;
      }
      const voucherId = await createVoucher({
        userId: user.id,
        requestId,
        transactionType: form.transaction_type,
        warehouseId: form.warehouse_id || null,
        toWarehouseId: form.to_warehouse_id || null,
        departmentId: form.department_id || null,
        toDepartmentId: form.to_department_id || null,
        date: form.date,
        notes: form.notes.trim() || null,
        approve,
        lines: lineInputs,
      });
      if (!inventorySessionsEnabled) await logAudit('create', 'transactions', `إضافة سند ${voucherTypeConfig[form.transaction_type].label}`, user.username, voucherId);
      show(approve ? 'تم حفظ السند واعتماده' : 'تم حفظ السند كمسودة');
      onSaved();
    } catch (error: unknown) {
      show(describeDatabaseError(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  const byId = new Map(items.map(item => [item.id, item]));
  const term = itemSearch.trim().toLowerCase();
  const filteredItems = items.filter(item => item.name.toLowerCase().includes(term) || item.code.toLowerCase().includes(term));
  const sourceName = (form.transaction_type === 'return' || form.transaction_type === 'transfer_dept' ? departments : warehouses)
    .find(location => location.id === source)?.name;
  const destinationName = (form.transaction_type === 'issue' || form.transaction_type === 'transfer_dept' ? departments : warehouses)
    .find(location => location.id === destination)?.name;
  const routeLabel = receipt ? `المستودع المستلم ${destinationName ?? '—'}` : `من ${sourceName ?? '—'} إلى ${destinationName ?? '—'}`;
  const bulkTitle = bulkTitles[form.transaction_type];
  const batchRoute = dablakRoute(form.transaction_type, form);
  const replaceableRows = (itemId: string) => materialLines.filter(line => {
    if (line.item_id !== itemId) return false;
    const route = dablakRoute(form.transaction_type, locationsFor(line));
    return route.from === batchRoute.from && route.to === batchRoute.to;
  });
  const stageBatch = (itemId: string, bundles: DablakFields[], replace = false) => {
    const replacedIds = new Set(replace ? replaceableRows(itemId).map(line => line.rowId) : []);
    try {
      const staged = batches.filter(batch => batch.itemId === itemId).flatMap(batch => batch.bundles);
      const retained = materialLines.filter(line => line.item_id === itemId &&
        !replacedIds.has(line.rowId) && line.dablakNumber.trim());
      validateDablakBatch([...staged, ...retained, ...bundles]);
    } catch (error) {
      show(error instanceof Error ? error.message : 'بيانات الدفعة غير صالحة.', 'error');
      return;
    }
    setBatches(previous => [...previous, { id: crypto.randomUUID(), itemId, bundles, replacedRowIds: [...replacedIds] }]);
    setBulkOpen(false);
  };
  const resolveBulkMovement = async (itemId: string, numbers: string[], signal: AbortSignal) => {
    if (form.transaction_type === 'receipt' || !source || !destination || !batchRoute.from) {
      throw new Error('اختر المصدر والجهة المستلمة أولًا.');
    }
    if (blockedDeparture(form.warehouse_id)) throw new Error(finalStorageError);
    if (!voucher) return fetchDablakForMovement(form.transaction_type, itemId, source, destination, numbers);
    const kept = voucher.status === 'approved' ? recordedBundleAtRoute(voucher, itemId, batchRoute) : new Map<string, DablakFields>();
    const changed = numbers.filter(number => !kept.has(dablakNumberKey(number)));
    const history = await fetchDablakHistoryForBatch(itemId, changed, viewTypes ? viewTypes.split(',') as TransactionType[] : [], signal);
    try {
      return resolveDablakBatchFromHistory(numbers, history, batchRoute.from, voucher.id, kept);
    } catch (missing) {
      if (!changed.length) throw missing;
      // Numbers registered without a receipt voucher: resolve the new ones in the database.
      const found = new Map((await fetchDablakForMovement(form.transaction_type, itemId, source, destination, changed))
        .map(row => [dablakNumberKey(row.dablakNumber), row]));
      return numbers.map(number => {
        const row = kept.get(dablakNumberKey(number)) ?? found.get(dablakNumberKey(number));
        if (!row) throw missing;
        return row;
      });
    }
  };
  const currentType = form.transaction_type;
  const requiresWarehouse = currentType !== 'transfer_dept';
  const hasDepartment = ['issue', 'return', 'transfer_dept'].includes(currentType);
  const selectedCount = materialLines.filter((line) => line.item_id).length;
  const totalQuantity = bulkQuantity + materialLines.reduce((sum, line) => sum + (isPositiveInteger(line.quantity) ? Number(line.quantity) : 0), 0);
  const sectionClass = 'voucher-v3-section rounded-xl border border-blue-100 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/30 p-3 sm:p-4';
  const footer = <div className="w-full flex flex-wrap justify-between items-center gap-3">
    <button type="button" className={`${buttonClass} border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-white`} onClick={onClose} disabled={saving}><X className="h-4 w-4"/>إلغاء</button>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={`${buttonClass} border border-blue-200 dark:border-slate-600 text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-slate-700`} onClick={() => setPreview(!preview)}><FileText className="w-4 h-4" />{preview ? 'إخفاء المعاينة' : 'معاينة'}</button>
      {voucher ? <button type="button" className={`${buttonClass} bg-green-700 hover:bg-green-800 text-white`} onClick={() => save(voucher.status === 'approved')} disabled={saving || historicalFraction}><Save className="w-4 h-4" />{saving ? 'جاري الحفظ...' : 'حفظ التعديل'}</button>
      : <>
        <button type="button" className={`${buttonClass} bg-slate-700 hover:bg-slate-800 text-white`} onClick={() => save(false)} disabled={saving}>حفظ كمسودة</button>
        {canApprove && <button type="button" className={`${buttonClass} bg-green-700 hover:bg-green-800 text-white`} onClick={() => save(true)} disabled={saving}><Save className="w-4 h-4" />{saving ? 'جاري الحفظ...' : 'حفظ واعتماد'}</button>}
      </>}
    </div>
  </div>;

  return <Modal open wide variant="voucher" onClose={onClose} title={voucher ? `إدارة السندات — تعديل سند ${voucher.voucher_number}` : 'إدارة السندات — إدخال سند (حركة مخزون)'} footer={footer}>
    <div dir="rtl" data-voucher-type={currentType} className="voucher-v3-form space-y-4 py-1 text-slate-900 dark:text-slate-100">

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">نوع السند:</span>
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 flex-1 gap-2">
          {allowedTypes.map((type) => {
            const cfg = voucherTypeConfig[type];
            const Icon = cfg.icon;
            return <button type="button" key={type} disabled={!!voucher || (lockBulkLocations && type !== currentType)} onClick={() => setForm((prev) => ({ ...prev, transaction_type: type }))}
              data-type={type} aria-pressed={currentType === type}
              className={`voucher-v3-type inline-flex items-center justify-center gap-2 min-h-12 rounded-lg border-2 text-sm sm:text-base font-bold transition-all disabled:cursor-not-allowed ${currentType === type ? 'selected shadow-sm' : ''}`}>
              <Icon className="w-5 h-5"/>{type === 'receipt' ? 'إدخال' : type === 'transfer_wh' ? 'تحويل بين المستودعات' : type === 'transfer_dept' ? 'تحويل بين الأقسام' : cfg.label}
            </button>;
          })}
        </div>
      </div>
      <div className={`${sectionClass} grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3`}>
        <div><label className="field-label">رقم السند</label><div className={`${inputClass} bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-100`} dir="ltr">{voucher?.voucher_number ?? 'يُحدد تلقائياً عند الحفظ'}</div></div>
        <div><label className="field-label">التاريخ</label><input type="date" value={form.date} disabled={!!voucher} onChange={(e) => setForm({ ...form, date: e.target.value })} className={inputClass}/></div>
        {requiresWarehouse && <div><label className="field-label">{currentType === 'transfer_wh' ? 'المستودع المصدر' : 'المستودع'}</label><select disabled={lockBulkLocations} value={form.warehouse_id} onChange={(e) => setForm({ ...form, warehouse_id: e.target.value })} className={inputClass}><option value="">اختر المستودع</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}</select></div>}
        {currentType === 'transfer_wh' && <div><label className="field-label">المستودع المستلم</label><select disabled={lockBulkLocations} value={form.to_warehouse_id} onChange={(e) => setForm({ ...form, to_warehouse_id: e.target.value })} className={inputClass}><option value="">اختر المستودع المستلم</option>{warehouses.filter((w) => w.id !== form.warehouse_id).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>}
        {hasDepartment && <div><label className="field-label">{currentType === 'transfer_dept' ? 'القسم المصدر' : 'القسم'}</label><select disabled={lockBulkLocations} value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })} className={inputClass}><option value="">اختر القسم</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}</select></div>}
        {currentType === 'transfer_dept' && <div><label className="field-label">القسم المستلم</label><select disabled={lockBulkLocations} value={form.to_department_id} onChange={(e) => setForm({ ...form, to_department_id: e.target.value })} className={inputClass}><option value="">اختر القسم المستلم</option>{departments.filter((d) => d.id !== form.department_id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>}
      </div>
      {bulkTitle && <div className={sectionClass}>
        {!bulkOpen && <button type="button" disabled={saving || historicalFraction || !canPickBulk} onClick={()=>setBulkOpen(true)}
          className={`${buttonClass} bg-blue-600 text-white`}>{bulkTitle}</button>}
        {bulkOpen && <DablakBulkPanel title={bulkTitle} routeLabel={routeLabel} items={items}
          resolveMovement={receipt ? undefined : resolveBulkMovement} onClose={() => setBulkOpen(false)}
          onAdd={stageBatch}
          replacementCount={voucher ? itemId => replaceableRows(itemId).length : undefined}
          onReplace={voucher ? (itemId, bundles) => stageBatch(itemId, bundles, true) : undefined}
        />}
        {batches.length > 0 && <ul className="mt-3 space-y-2">
          {batches.map(batch=><li key={batch.id} className="flex justify-between gap-3 rounded border border-blue-200 px-3 py-2 dark:border-slate-600">
            <span>{byId.get(batch.itemId)?.name ?? '—'} — <strong>{batch.bundles.length} دبلك</strong> — {routeLabel}
              {batch.replacedRowIds.length > 0 && <small className="block">تستبدل {batch.replacedRowIds.length} من أسطر المادة عند الحفظ</small>}
            </span>
            <button type="button" className="text-red-700 dark:text-red-300" disabled={saving}
              onClick={() => setBatches(previous => previous.filter(entry => entry.id !== batch.id))}>
              {batch.replacedRowIds.length ? 'التراجع عن الاستبدال' : 'حذف الدفعة'}
            </button>
          </li>)}
        </ul>}
      </div>}
      {historicalFraction && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-800">يحتوي السند على كمية تاريخية كسرية؛ يتعذّر تعديله حفاظًا على القيم الأصلية.</p>}
      <div className={sectionClass}>
        <div className="flex flex-wrap gap-3 items-center justify-between mb-3">
          <button type="button" onClick={() => { const line = newLine(); setLines(prev => [...prev, line]); setLinePage(Math.floor(visibleRows.length/pageSize)); }} className={`${buttonClass} bg-blue-600 hover:bg-blue-700 text-white`}><Plus className="h-4 w-4"/>إضافة مادة</button>
          <div className="flex items-center gap-2 relative w-full md:w-[370px]">
            <Search className="absolute right-3 h-4 w-4 text-slate-500 dark:text-slate-300" />
            <input value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} placeholder="بحث عن مادة بالاسم أو الرقم" aria-label="بحث عن مادة" className={`${inputClass} pr-10`}/>
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border border-blue-200 dark:border-slate-600">
          <table className="w-full min-w-[1210px] text-sm text-right" data-voucher-type={currentType}>
            <thead><tr className="bg-blue-100 dark:bg-slate-700">
              <th className={`${headClass} w-10`}>#</th>
              <th className={headClass}>رقم المادة</th><th className={`${headClass} min-w-[200px]`}>اسم المادة</th>
              <th className={headClass}>المستودع</th><th className={`${headClass} w-32`}>الكمية</th>
              <th className={headClass}>الوحدة</th>
              {dablakFields.map(({ key, label }) => <th key={key} className={`${headClass} w-28`}>{label}</th>)}
              <th className={`${headClass} min-w-[180px]`}>الملاحظات</th>
              <th className={`${headClass} w-16`}>إجراء</th>
            </tr></thead>
            <tbody>{visibleRows.slice(activeLinePage * pageSize, (activeLinePage + 1) * pageSize).map(({ line, index }) => {
              const item = byId.get(line.item_id);
              const lineLocations = locationsFor(line);
              const sourceKey = dablakRoute(currentType, lineLocations).from;
              const waitingForSerial = !receipt && Boolean(line.dablakNumber.trim()) &&
                (line.serialSource !== sourceKey || !line.serialFrom || !line.serialTo);
              const options = item && !filteredItems.some((i) => i.id === item.id) ? [item, ...filteredItems] : filteredItems;
              return <tr key={line.rowId} className="border-t border-blue-100 dark:border-slate-700 odd:bg-white even:bg-blue-50/70 dark:odd:bg-slate-900 dark:even:bg-slate-800">
                <td className="p-2 font-bold text-slate-800 dark:text-slate-100">{index + 1}</td><td className="p-2 font-mono text-xs text-slate-800 dark:text-slate-200" dir="ltr">{item?.code ?? '—'}</td>
                <td className="p-2"><select value={line.item_id} onChange={(e) => updateLine(index, { item_id: e.target.value, previousLineId: undefined, serialSource: undefined })} className={inputClass}><option value="">اختر المادة</option>{options.map((i) => <option key={i.id} value={i.id}>{i.name} — {i.code}</option>)}</select>
                  {currentType === 'issue' && !voucher && item && form.warehouse_id && <DablakIssuePicker key={form.warehouse_id+item.id} warehouseId={form.warehouse_id} itemId={item.id}
                    onPick={fields=>updateLine(index,{...fields,quantity:'1',serialSource:sourceKey})}/>}
                  {currentType === 'return' && !voucher && item && form.department_id && <DablakIssuePicker fromDepartment key={form.department_id+item.id} warehouseId={form.department_id} itemId={item.id}
                    onPick={fields=>updateLine(index,{...fields,quantity:'1',serialSource:sourceKey})}/>}
                </td>
                <td className="p-2 text-slate-700 dark:text-slate-200">{requiresWarehouse ? warehouses.find(w => w.id === lineLocations.warehouse_id)?.name ?? '—' : departments.find(d => d.id === lineLocations.department_id)?.name ?? '—'}</td>
                <td className="p-2"><input aria-label={`كمية المادة ${index + 1}`} type="number" inputMode="numeric" min="1" step="1" value={line.quantity} onChange={(e) => updateLine(index, { quantity: e.target.value })} className={inputClass}/></td>
                <td className="p-2 text-slate-700 dark:text-slate-200">{item?.unit ?? '—'}</td>
                {dablakFields.map(({ key, label }) => <td key={key} className="p-2">
                  <input type="text" inputMode="numeric" dir="ltr" aria-label={`${label}، السطر ${index + 1}`}
                    readOnly={!receipt && key !== 'dablakNumber'} disabled={saving}
                    value={key !== 'dablakNumber' && waitingForSerial ? '' : line[key]}
                    onChange={event => {
                      const value = event.target.value;
                      if (key === 'dablakNumber' && !receipt) {
                        updateLine(index, { ...emptyDablak, dablakNumber: value, serialSource: undefined });
                      } else {
                        updateLine(index, { [key]: value });
                      }
                    }}
                    className={inputClass}/>
                  {key === 'dablakNumber' && waitingForSerial && <DablakNumberLookup
                    key={JSON.stringify([line.dablakNumber, line.item_id, sourceKey, viewTypes])}
                    rowId={line.rowId} number={line.dablakNumber} source={sourceKey} itemId={line.item_id}
                    voucherId={voucher?.id} viewTypes={viewTypes}
                    type={currentType} destination={dablakRoute(currentType, lineLocations).to} onResolved={onSerialResolved}/>}
                </td>)}
                <td className="p-2"><input value={line.notes} onChange={(e) => updateLine(index, { notes: e.target.value })} placeholder="ملاحظات المادة" className={inputClass}/></td>
                <td className="p-2">
                  <div className="flex items-center gap-1">
                    <button type="button" disabled={!item} aria-label={`إضافة دبلك لنفس المادة، السطر ${index + 1}`} title="إضافة دبلك لنفس المادة"
                      onClick={() => {
                        const next = { ...newLine(), item_id: line.item_id, quantity: '1' };
                        setLines(prev => [...prev.slice(0, index + 1), next, ...prev.slice(index + 1)]);
                      }} className="p-2 text-blue-700 hover:bg-blue-50 dark:hover:bg-slate-700 rounded disabled:opacity-30 dark:text-blue-300">
                      <Plus className="w-4 h-4" />
                    </button>
                    <button type="button" disabled={visibleRows.length === 1 && !batches.length} onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))} aria-label={`حذف المادة ${index + 1}`} className="p-2 text-red-600 hover:bg-red-50 dark:hover:bg-slate-700 rounded disabled:opacity-30 dark:text-red-300"><Trash2 className="w-4 h-4" /></button>
                  </div>
                </td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {visibleRows.length>pageSize && <div className="mt-2 flex items-center gap-3 text-sm">
          <button type="button" className={buttonClass} disabled={activeLinePage===0} onClick={()=>setLinePage(activeLinePage-1)}>السابق</button>
          <span>صفحة {activeLinePage+1} من {Math.ceil(visibleRows.length/pageSize)}</span>
          <button type="button" className={buttonClass} disabled={(activeLinePage+1)*pageSize>=visibleRows.length} onClick={()=>setLinePage(activeLinePage+1)}>التالي</button>
        </div>}
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">استخدم زر + بجانب المادة لإضافة دبلك آخر لها بكمية 1.</p>
        {itemSearch && filteredItems.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300 mt-2">لا توجد مواد تطابق البحث</p>}
      </div>
      {voucher && <div className={sectionClass}><label className="field-label">سبب التعديل (مطلوب ويُحفظ في سجل التدقيق)</label><textarea value={reason} rows={2} onChange={(e) => setReason(e.target.value)} placeholder="سبب تعديل السند" className={inputClass}/></div>}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className={sectionClass}><h3 className="font-bold text-sm text-blue-950 dark:text-blue-200 flex items-center gap-2 mb-3"><Layers className="w-4 h-4"/>ملخص الحركة والمخزون</h3>
          <div className="space-y-2 text-sm"><p className="flex justify-between"><span>عدد الأسطر</span><strong>{selectedCount + bulkQuantity}</strong></p><p className="flex justify-between"><span>مجموع الأعداد المدخلة</span><strong>{totalQuantity}</strong></p><p className="text-xs text-slate-500 dark:text-slate-300">كل كمية تخص مادتها ووحدتها؛ لا تعتبر مجموع الأعداد رصيداً موحداً.</p><p className="flex justify-between"><span>حالة السند</span><strong>{voucher?.status === 'approved' ? 'معتمد' : voucher?.status === 'draft' ? 'مسودة' : 'جديد'}</strong></p></div>
        </div>
        <div className={sectionClass}><label className="field-label flex gap-2 items-center"><FileText className="w-4 h-4 text-blue-600 dark:text-blue-300"/>ملاحظات السند</label><textarea rows={4} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="أدخل ملاحظات عامة عن هذا السند" className={inputClass}/></div>
      </div>
      {preview && <div className={`${sectionClass} text-sm`}><h3 className="font-bold mb-2 text-slate-800 dark:text-slate-100">معاينة البيانات قبل الحفظ</h3>
        <p>النوع: {voucherTypeConfig[currentType].label} | رقم السند: {voucher?.voucher_number ?? 'تلقائي'} | التاريخ: {form.date}</p>
        <p>المستودع: {routeLabel} | القسم: {departments.find((d) => d.id === form.department_id)?.name ?? '—'}</p>
        <div className="mt-2 space-y-1">{materialLines.map((line, index) => <p key={line.rowId}>{index + 1}. {byId.get(line.item_id)?.name ?? '—'} — {line.quantity || '—'} {byId.get(line.item_id)?.unit ?? ''}
          {line.dablakNumber && <span> — دبلك <bdi>{line.dablakNumber}</bdi>، من <bdi>{line.serialFrom || '—'}</bdi> إلى <bdi>{line.serialTo || '—'}</bdi></span>}
        </p>)}</div>
        {batches.map(batch=><div key={batch.id} className="mt-3"><h4 className="font-bold">{byId.get(batch.itemId)?.name ?? '—'}</h4>
          <DablakPreview bundles={batch.bundles}/></div>)}
      </div>}
    </div>
  </Modal>;
}
