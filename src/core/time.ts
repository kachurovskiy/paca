export const isTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));

/** Keep the precision beyond Date.parse's three fractional digits, ignoring trailing zeros. */
export function subMillisecond(time: string): string {
  return (time.match(/\.(\d+)(?:Z|[+-]\d{2}:?\d{2})$/i)?.[1] ?? '').slice(3).replace(/0+$/, '');
}

export function compareTimes(a: string, b: string): number {
  const milliseconds = Date.parse(a) - Date.parse(b);
  if (milliseconds) return milliseconds;
  const left = subMillisecond(a), right = subMillisecond(b);
  return left < right ? -1 : left > right ? 1 : 0;
}
