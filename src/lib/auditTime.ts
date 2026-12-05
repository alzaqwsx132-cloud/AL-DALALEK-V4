const dateFields = {
  timeZone: 'Asia/Baghdad',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
} as const;

const auditTime = new Intl.DateTimeFormat('ar-IQ-u-ca-gregory-nu-latn', {
  ...dateFields,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const auditDay = new Intl.DateTimeFormat('en-CA', dateFields);

export function formatAuditTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? '—' : auditTime.format(date);
}

export function auditDayKey(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const parts = Object.fromEntries(auditDay.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
