const MAX_INVENTORY_QUANTITY = 999_999_999_999;

export function isPositiveInteger(value: string | number): boolean {
  const text = String(value).trim();
  if (!/^[0-9]+$/.test(text)) return false;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_INVENTORY_QUANTITY;
}
