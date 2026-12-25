import { lowerBound } from './bar-history';

/** Fractional bar positions mapped to UTC, including whitespace beyond the loaded candles. */
export function timeAtIndex(index: number, times: readonly number[], interval: number): number {
  const last = times.length - 1;
  if (!times.length) return NaN;
  if (index <= 0) return times[0] + index * interval;
  if (index >= last) return times[last] + (index - last) * interval;
  const left = Math.floor(index);
  return times[left] + (index - left) * (times[left + 1] - times[left]);
}

export function indexAtTime(time: number, times: readonly number[], interval: number): number {
  const last = times.length - 1;
  if (!times.length) return NaN;
  if (time <= times[0]) return (time - times[0]) / interval;
  if (time >= times[last]) return last + (time - times[last]) / interval;
  const hi = lowerBound(times, time, t => t), lo = hi - 1;
  return lo + (time - times[lo]) / (times[hi] - times[lo]);
}

