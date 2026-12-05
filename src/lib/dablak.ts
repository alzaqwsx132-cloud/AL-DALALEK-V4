export const dablakFields = [
  { key: 'dablakNumber', label: 'رقم الدبلك' },
  { key: 'serialFrom', label: 'التسلسل من' },
  { key: 'serialTo', label: 'التسلسل إلى' },
] as const;

export type DablakFields = Record<(typeof dablakFields)[number]['key'], string>;

export const emptyDablak: DablakFields = { dablakNumber: '', serialFrom: '', serialTo: '' };

const digits = /^[0-9٠-٩۰-۹]+$/u;
const enteredDigits = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';
const storedDablak = /(?:^|\n\n)⟦بيانات الدبلك⟧\nرقم الدبلك: ([0-9٠-٩۰-۹]+)\nالتسلسل من: ([0-9٠-٩۰-۹]+)\nالتسلسل إلى: ([0-9٠-٩۰-۹]+)$/u;

function comparableSerial(value: string): string {
  return value.replace(/[٠-٩۰-۹]/gu, digit => String(enteredDigits.indexOf(digit) % 10)).replace(/^0+/u, '');
}

export function dablakNumberKey(number: string): string {
  return comparableSerial(number.trim());
}

export function dablakNumberMatches(value: string, search: string): boolean {
  return dablakNumberKey(value) === dablakNumberKey(search);
}

export function dablakNumberPattern(search: string): string | null {
  const number = search.trim();
  if (number.length > 100 || !digits.test(number)) return null;
  const normalized = comparableSerial(number);
  const places = [...normalized].map(digit => {
    const index = Number(digit);
    return `[${digit}${enteredDigits[index]}${enteredDigits[index + 10]}]`;
  }).join('');
  const exactNumber = normalized ? `[0٠۰]*${places}` : '[0٠۰]+';
  return `⟦بيانات الدبلك⟧\\nرقم الدبلك: ${exactNumber}\\nالتسلسل من:`;
}

export function validateDablak(fields: DablakFields, quantity: number): string | null {
  const values = dablakFields.map(({ key }) => fields[key].trim());
  if (values.every(value => value === '')) return null;
  if (values.some(value => value === '')) return 'أكمل رقم الدبلك وبداية التسلسل ونهايته.';
  if (values.some(value => !digits.test(value))) return 'أدخل رقم الدبلك والتسلسل بالأرقام فقط.';
  const from = comparableSerial(values[1]);
  const to = comparableSerial(values[2]);
  if (to.length < from.length || (to.length === from.length && to < from)) {
    return 'نهاية التسلسل يجب أن تساوي بدايته أو تكون أكبر منها.';
  }
  if (quantity !== 1) return 'سجّل كل دبلك في سطر مستقل بكمية 1.';
  return null;
}

// Store the three values with the existing voucher-line notes, keeping the text readable in older clients.
export function writeDablakNotes(notes: string | null, fields: DablakFields | undefined, quantity: number): string | null {
  if (!fields) return notes;
  const error = validateDablak(fields, quantity);
  if (error) throw new Error(error);
  if (!fields.dablakNumber.trim()) return notes;

  const details = dablakFields.map(({ key, label }) => label + ': ' + fields[key].trim()).join('\n');
  return [notes, '⟦بيانات الدبلك⟧\n' + details].filter(Boolean).join('\n\n');
}

export function readDablakNotes(notes: string | null | undefined): { notes: string | null; dablak: DablakFields | null } {
  const match = notes?.match(storedDablak);
  if (!match) return { notes: notes ?? null, dablak: null };
  return {
    notes: notes?.slice(0, match.index) || null,
    dablak: { dablakNumber: match[1], serialFrom: match[2], serialTo: match[3] },
  };
}
