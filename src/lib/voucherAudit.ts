import type { AuditLogEntry, TransactionType } from '@/lib/supabase';
import { voucherStatusConfig, voucherTypeConfig } from '@/lib/voucherTypes';
import { dablakFields, readDablakNotes } from '@/lib/dablak';

export type AuditSnapshot = Record<string, unknown>;
export type NameLookup = Map<string, string>;
export type AuditNameLookups = { items: NameLookup; warehouses: NameLookup; departments: NameLookup };

type FieldDef = { key: string; label: string; nameKey?: string; lookup?: keyof AuditNameLookups };

export const HEADER_FIELDS: FieldDef[] = [
  { key: 'voucher_date', label: 'تاريخ السند' },
  { key: 'warehouse_id', nameKey: 'warehouse_name', lookup: 'warehouses', label: 'المستودع' },
  { key: 'to_warehouse_id', nameKey: 'to_warehouse_name', lookup: 'warehouses', label: 'المستودع المستلم' },
  { key: 'department_id', nameKey: 'department_name', lookup: 'departments', label: 'القسم' },
  { key: 'to_department_id', nameKey: 'to_department_name', lookup: 'departments', label: 'القسم المستلم' },
  { key: 'notes', label: 'ملاحظات السند' },
];

export const LINE_FIELDS: FieldDef[] = [
  { key: 'item_id', nameKey: 'item_name', lookup: 'items', label: 'المادة' },
  { key: 'quantity', label: 'الكمية' },
  { key: 'unit', label: 'الوحدة' },
  { key: 'warehouse_id', nameKey: 'warehouse_name', lookup: 'warehouses', label: 'المستودع' },
  { key: 'to_warehouse_id', nameKey: 'to_warehouse_name', lookup: 'warehouses', label: 'المستودع المستلم' },
  { key: 'department_id', nameKey: 'department_name', lookup: 'departments', label: 'القسم' },
  { key: 'to_department_id', nameKey: 'to_department_name', lookup: 'departments', label: 'القسم المستلم' },
  ...dablakFields,
  { key: 'notes', label: 'ملاحظات الصنف' },
];

export const EMPTY_VALUE = '—';
const UNKNOWN_NAME = 'غير معروف';

export type FieldChange = { label: string; before: string; after: string };

export type LineChange = {
  kind: 'added' | 'removed' | 'modified';
  name: string;
  before: AuditSnapshot | null;
  after: AuditSnapshot | null;
  changes: FieldChange[];
};

export type VoucherEditSummary = {
  voucherNumber: string;
  voucherTypeLabel: string;
  editorName: string;
  editorUsername: string | null;
  reason: string;
  statusBefore: string;
  statusAfter: string;
};

function isSnapshot(value: unknown): value is AuditSnapshot {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rawText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

export function isVoucherEditEntry(entry: AuditLogEntry): boolean {
  return entry.module === 'transactions'
    && entry.action === 'edit'
    && isSnapshot(entry.old_data)
    && isSnapshot(entry.new_data)
    && Array.isArray(entry.old_data.lines)
    && Array.isArray(entry.new_data.lines);
}

export function getSnapshotLines(snapshot: AuditSnapshot): AuditSnapshot[] {
  const lines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  return lines.filter(isSnapshot);
}

function fieldValue(snapshot: AuditSnapshot, field: FieldDef): string {
  return rawText(snapshot[field.key]);
}

function displayField(snapshot: AuditSnapshot, field: FieldDef, lookups: AuditNameLookups): string {
  const id = fieldValue(snapshot, field);
  if (!field.nameKey) return id === '' ? EMPTY_VALUE : id;
  if (id === '') return field.key === 'item_id' ? UNKNOWN_NAME : EMPTY_VALUE;
  const storedName = snapshot[field.nameKey];
  if (typeof storedName === 'string' && storedName !== '') return storedName;
  return (field.lookup && lookups[field.lookup].get(id)) || UNKNOWN_NAME;
}

function diffFields(before: AuditSnapshot, after: AuditSnapshot, fields: FieldDef[], lookups: AuditNameLookups): FieldChange[] {
  return fields.flatMap((field) => {
    if (fieldValue(before, field) === fieldValue(after, field)) return [];
    return [{
      label: field.label,
      before: displayField(before, field, lookups),
      after: displayField(after, field, lookups),
    }];
  });
}

export function diffVoucherHeader(before: AuditSnapshot, after: AuditSnapshot, lookups: AuditNameLookups): FieldChange[] {
  return diffFields(before, after, HEADER_FIELDS, lookups);
}

function unpackLine(line: AuditSnapshot): AuditSnapshot {
  const { notes, dablak } = readDablakNotes(rawText(line.notes));
  return { ...line, ...dablak, notes };
}

export function diffVoucherLines(beforeLines: AuditSnapshot[], afterLines: AuditSnapshot[], lookups: AuditNameLookups): LineChange[] {
  const matchedBefore = new Set<number>();
  const changes: LineChange[] = [];
  const itemField = LINE_FIELDS[0];

  const originals = beforeLines.map(unpackLine);
  const candidates = afterLines.map(line => ({ after: unpackLine(line), index: -1 }));
  // Identical rows take priority, so reordering repeated items creates no false differences.
  for (const candidate of candidates) {
    const index = originals.findIndex((line, i) => !matchedBefore.has(i)
      && LINE_FIELDS.every(field => fieldValue(line, field) === fieldValue(candidate.after, field)));
    if (index >= 0) { candidate.index = index; matchedBefore.add(index); }
  }
  for (const { after, index: exact } of candidates) {
    if (exact >= 0) continue;
    const remaining = originals.map((line, i) => ({ line, i }))
      .filter(({ line, i }) => !matchedBefore.has(i) && rawText(line.item_id) === rawText(after.item_id));
    const sameDablak = after.dablakNumber
      ? remaining.find(({ line }) => line.dablakNumber === after.dablakNumber)
      : undefined;
    const index = sameDablak?.i ?? remaining.find(({ line }) => rawText(line.line_no) === rawText(after.line_no))?.i
      ?? (remaining.length === 1 ? remaining[0].i : -1);
    if (index === -1) {
      changes.push({ kind: 'added', name: displayField(after, itemField, lookups), before: null, after, changes: [] });
      continue;
    }
    matchedBefore.add(index);
    const before = originals[index];
    const fieldChanges = diffFields(before, after, LINE_FIELDS, lookups);
    if (fieldChanges.length > 0) {
      changes.push({ kind: 'modified', name: displayField(after, itemField, lookups), before, after, changes: fieldChanges });
    }
  }

  originals.forEach((before, i) => {
    if (matchedBefore.has(i)) return;
    changes.push({ kind: 'removed', name: displayField(before, itemField, lookups), before, after: null, changes: [] });
  });

  return changes;
}

export function describeLineFields(snapshot: AuditSnapshot, lookups: AuditNameLookups): { label: string; value: string }[] {
  const line = unpackLine(snapshot);
  return LINE_FIELDS
    .map((field) => ({ label: field.label, value: displayField(line, field, lookups) }))
    .filter((row) => row.value !== EMPTY_VALUE);
}

export function summarizeVoucherEdit(entry: AuditLogEntry): VoucherEditSummary {
  const before = entry.old_data ?? {};
  const after = entry.new_data ?? {};
  const statusLabel = (status: unknown) => {
    const key = rawText(status) as keyof typeof voucherStatusConfig;
    return voucherStatusConfig[key]?.label ?? (rawText(status) || EMPTY_VALUE);
  };
  const typeKey = rawText(after.voucher_type ?? before.voucher_type) as TransactionType;
  return {
    voucherNumber: rawText(after.voucher_number ?? before.voucher_number) || EMPTY_VALUE,
    voucherTypeLabel: voucherTypeConfig[typeKey]?.label ?? (typeKey || EMPTY_VALUE),
    editorName: rawText(after.editor_name) || entry.user_name || EMPTY_VALUE,
    editorUsername: rawText(after.editor_username) || null,
    reason: rawText(after.reason) || entry.description || EMPTY_VALUE,
    statusBefore: statusLabel(before.status),
    statusAfter: statusLabel(after.status),
  };
}
