import { chartPrecision } from '../core/chart-symbol';
import { indexAtTime } from './view-range';
import type { ChartPoint } from './workspace';

function duration(seconds: number, interval: number): string {
  // Daily and longer candles can be an hour apart from midnight after a DST change.
  const minutes = interval >= 86400 ? Math.round(seconds / 86400) * 1440 : Math.round(seconds / 60);
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes / 60) % 24, rest = minutes % 60;
  return [days && days+'d', hours && hours+'h', rest && rest+'m'].filter(Boolean).join(' ') || '0m';
}

export function priceChange(start: number, end: number, symbol = ''): string {
  const change = end - start, sign = change > 0 ? '+' : '';
  return sign + change.toFixed(chartPrecision(symbol,start,Math.min(start,end) < 1 ? 4 : 2)) +
    ' (' + sign + (100 * change / start).toFixed(2) + '%)';
}

export function timeChange(start: number, end: number, times: readonly number[], interval: number): string {
  // Count slots on the actual timeline, but include weekends and session gaps in elapsed time.
  const count = Math.round(Math.abs(indexAtTime(end, times, interval) - indexAtTime(start, times, interval)));
  return count + (count === 1 ? ' bar' : ' bars') + ' · ' + duration(Math.abs(end-start), interval);
}

export function measurement(a: ChartPoint, b: ChartPoint, times: readonly number[], interval: number, symbol?: string) {
  return { price: priceChange(a.price,b.price,symbol), span: timeChange(a.time,b.time,times,interval) };
}
