import { dablakNumberKey, validateDablak, type DablakFields } from './dablak';

export const maxBulkDablak = 5000;
export type DablakRange = { first: string; last: string };
export type DablakBatch = {
  id: string;
  itemId: string;
  bundles: DablakFields[];
  replacedRowIds: string[];
};

export function prepareBulkVoucherLines(
  batch: DablakBatch,
  replaced: readonly { dablakNumber: string; notes: string; previousLineId?: string }[],
) {
  const previous = new Map(replaced.filter(line => line.dablakNumber.trim())
    .map(line => [dablakNumberKey(line.dablakNumber), line]));
  const commonNotes = [...new Set(replaced.filter(line => !line.dablakNumber.trim())
    .map(line => line.notes.trim()).filter(Boolean))];
  return batch.bundles.map(dablak => {
    const existing = previous.get(dablakNumberKey(dablak.dablakNumber));
    const notes = existing?.notes.trim();
    return {
      itemId: batch.itemId,
      quantity: 1,
      dablak,
      previousLineId: existing?.previousLineId,
      notes: [...new Set([...commonNotes, ...(notes ? [notes] : [])])].join('\n') || null,
    };
  });
}

const arabicDigits = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';
const digitsOnly = /^[0-9٠-٩۰-۹]{1,100}$/u;

function parseDigits(value: string, label: string): bigint {
  const text = value.trim();
  if (!digitsOnly.test(text)) throw new Error(`أدخل ${label} بالأرقام فقط (حتى 100 خانة).`);
  return BigInt(text.replace(/[٠-٩۰-۹]/gu, digit => String(arabicDigits.indexOf(digit) % 10)));
}

function formatLike(value: bigint, sample: string, width: number) {
  const alphabet = /[٠-٩]/u.test(sample) ? arabicDigits.slice(0, 10) : /[۰-۹]/u.test(sample) ? arabicDigits.slice(10) : '0123456789';
  return value.toString().padStart(width, '0').replace(/[0-9]/gu, digit => alphabet[Number(digit)]);
}

function expandRanges(ranges: DablakRange[]): string[] {
  const numbers: string[] = [];
  const seen = new Set<bigint>();
  for (const range of ranges) {
    const first = parseDigits(range.first, 'أول رقم دبلك');
    const last = parseDigits(range.last, 'آخر رقم دبلك');
    const length = last - first + 1n;
    if (length < 1n) throw new Error('آخر رقم دبلك يجب أن يساوي الأول أو يكون أكبر منه.');
    if (length + BigInt(numbers.length) > BigInt(maxBulkDablak)) throw new Error(`الحد الأقصى للدفعة ${maxBulkDablak} دبلك.`);
    const startText = range.first.trim();
    const endText = range.last.trim();
    const padded = startText.length > first.toString().length || endText.length > last.toString().length;
    const width = padded ? Math.max(startText.length, endText.length) : 0;
    for (let number = first; number <= last; number++) {
      const label = formatLike(number, startText, width);
      if (seen.has(number)) throw new Error(`رقم الدبلك ${label} مكرر في النطاقات.`);
      seen.add(number);
      numbers.push(label);
    }
  }
  return numbers;
}

export function requireBulkDablakQuantity(quantity: number) {
  if (quantity < 2) throw new Error('الدفعة بالجملة تبدأ من دبلكين (2 ق).');
  if (quantity > maxBulkDablak) throw new Error(`الحد الأقصى للدفعة ${maxBulkDablak} دبلك.`);
}

export function expandDablakSelection(ranges: DablakRange[]): string[] {
  const numbers = expandRanges(ranges.map(range => ({ first: range.first, last: range.last.trim() || range.first })));
  requireBulkDablakQuantity(numbers.length);
  return numbers;
}

export function generateDablak(ranges: DablakRange[], firstPaper: string, papersPerBundle: string): DablakFields[] {
  const count = parseDigits(papersPerBundle, 'عدد الأرقام في كل دبلك');
  if (count < 1n) throw new Error('عدد الأرقام في كل دبلك يجب أن يكون أكبر من صفر.');
  let paper = parseDigits(firstPaper, 'أول رقم ورقة');
  const paperWidth = firstPaper.trim().length;
  const bundles = expandRanges(ranges).map(dablakNumber => {
    const end = paper + count - 1n;
    const bundle = {
      dablakNumber,
      serialFrom: formatLike(paper, firstPaper, paperWidth),
      serialTo: formatLike(end, firstPaper, paperWidth),
    };
    paper = end + 1n;
    return bundle;
  });
  validateDablakBatch(bundles);
  return bundles;
}

export function validateDablakBatch(bundles: DablakFields[]) {
  if (!bundles.length) throw new Error('أضف دبلكًا واحدًا على الأقل.');
  const seen = new Set<bigint>();
  const intervals = bundles.map(bundle => {
    const error = validateDablak(bundle, 1);
    if (error) throw new Error(error);
    const number = parseDigits(bundle.dablakNumber, 'رقم الدبلك');
    if (seen.has(number)) throw new Error(`رقم الدبلك ${bundle.dablakNumber} مكرر للمادة نفسها.`);
    seen.add(number);
    return { label:bundle.dablakNumber, start:parseDigits(bundle.serialFrom,'التسلسل من'), end:parseDigits(bundle.serialTo,'التسلسل إلى') };
  }).sort((a,b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  for (let index = 1; index < intervals.length; index++) {
    if (intervals[index].start <= intervals[index - 1].end)
      throw new Error(`التسلسل متداخل بين الدبلك ${intervals[index - 1].label} والدبلك ${intervals[index].label}.`);
  }
}
