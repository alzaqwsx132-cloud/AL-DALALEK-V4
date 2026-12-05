import { dablakFields, type DablakFields } from './dablak';
import { maxBulkDablak, validateDablakBatch } from './dablakBulk';
import type { Cell } from 'exceljs';

function readNumber(cell: Cell): string {
  const value = cell.value;
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && String(value).length <= 15) {
    const text = String(value);
    return /^0+$/u.test(cell.numFmt ?? '') ? text.padStart(cell.numFmt.length, '0') : text;
  }
  throw new Error('استخدم نصًا أو رقمًا صحيحًا في حقول الدبلك. خزّن الأرقام التي تتجاوز 15 خانة كنص في Excel.');
}

export async function importDablakExcel(file: File): Promise<DablakFields[]> {
  if (!/\.xlsx$/iu.test(file.name) || file.size > 5 * 1024 * 1024) throw new Error('اختر ملف Excel بصيغة ‎.xlsx‎ وحجم لا يزيد على 5 ميغابايت.');
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('ملف Excel لا يحتوي على ورقة بيانات.');
  const columns = new Map<string, number>();
  const headers = new Set<string>(dablakFields.map(field => field.label));
  sheet.getRow(1).eachCell((cell, column) => {
    const label = cell.text.trim();
    if (!headers.has(label)) return;
    if (columns.has(label)) throw new Error(`العمود «${label}» مكرر.`);
    columns.set(label, column);
  });
  if (columns.size !== dablakFields.length) throw new Error('الصف الأول يجب أن يحتوي على «رقم الدبلك» و«التسلسل من» و«التسلسل إلى».');

  const bundles: DablakFields[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    try {
      const [dablakNumber, serialFrom, serialTo] = dablakFields.map(({label}) => readNumber(row.getCell(columns.get(label)!)));
      if (!dablakNumber && !serialFrom && !serialTo) return;
      if (!dablakNumber || !serialFrom || !serialTo) throw new Error('أكمل الحقول الثلاثة.');
      bundles.push({dablakNumber, serialFrom, serialTo});
      if (bundles.length > maxBulkDablak) throw new Error(`الحد الأقصى للدفعة ${maxBulkDablak} دبلك.`);
    } catch (error) {
      throw new Error(`الصف ${rowNumber} — ${error instanceof Error ? error.message : 'تعذر قراءة السطر.'}`);
    }
  });
  validateDablakBatch(bundles);
  return bundles;
}
