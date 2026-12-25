import type { Bar, Timeframe } from './types';

/** A failed refresh can still supply previously verified candles for display. */
export interface BarHistoryResult { bars: Bar[]; error?: string }

/** A download batch, not a limit on the chart's accumulated history. */
export const CHART_PAGE_BARS = 10_000;
export const CHART_HISTORY_START = '1970-01-01T00:00:00.000Z';
export const CHART_LOOKBACK: Record<Timeframe, number> = { '1Min': 60, '2Min': 90, '3Min': 90, '10Min': 180, '30Min': 365, '45Min': 365, '2Hour': 1095, '4Hour': 1095, '6Hour': 1095, '1Month': 7300, '5Min': 180, '15Min': 365, '1Hour': 1095, '1Day': 7300, '1Week': 7300 };

/** Use the same price, volume and timestamp checks on downloads, cache reads and chart input. */
export function validatedBarTime(bar: Bar): number | null {
  if (typeof bar?.t !== 'string' || ![bar.o, bar.h, bar.l, bar.c, bar.v].every(Number.isFinite) ||
      bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c) || bar.v < 0) return null;
  const time = Date.parse(bar.t);
  return Number.isFinite(time) ? time : null;
}

export function orderedBars(bars: Map<number, Bar>, limit = bars.size): Bar[] {
  const times = [...bars.keys()].sort((a,b) => a - b);
  return (times.length > limit ? times.slice(-limit) : times).map(time => bars.get(time)!);
}

/** First item at or above the target in a sorted series, or its length. */
export function lowerBound<T>(items: readonly T[], target: number, value: (item: T) => number): number {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (value(items[mid]) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
