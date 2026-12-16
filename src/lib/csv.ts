export function safeCsvCell(text: string | number): string {
  const value = String(text);
  // Prevent CSV formula injection when opened in Excel.
  const cleaned = typeof text === 'number' ? value : (/^[=+@\-\t\r]/.test(value) ? `'${value}` : value);
  return `"${cleaned.replace(/"/g, '""')}"`;
}

export function buildCsv(headers: (string | number)[], rows: (string | number)[][]): string {
  return [headers, ...rows].map((row) => row.map(safeCsvCell).join(',')).join('\r\n');
}

export function exportCsv(filename: string, headers: (string | number)[], rows: (string | number)[][]): void {
  const csv = '\ufeff' + buildCsv(headers, rows);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
