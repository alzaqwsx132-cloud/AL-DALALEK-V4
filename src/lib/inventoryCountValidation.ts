export function validateCountQuantity(value: string): number | null {
  if (!/^(0|[1-9]\d*)$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed <= 999_999_999_999 ? parsed : null;
}
