import type { Timeframe } from '../core/types';
import { calendarTimeToUtc, nextDate } from '../core/exchange-session';
import type { Candle } from './types';

export const horizons = { '5D': '5 days', '1M': '1 month', '3M': '3 months', '6M': '6 months' };
export type Horizon = keyof typeof horizons;
export type Cadence = 'daily' | 'weekly' | 'monthly';
export function projectionSpec(timeframe: Timeframe, horizon: Horizon) {
  const cadence: Cadence = timeframe === '1Month' ? 'monthly' : timeframe === '1Week' ? 'weekly' : 'daily';
  const steps = {
    daily: { '5D': 5, '1M': 21, '3M': 63, '6M': 126 },
    weekly: { '5D': 1, '1M': 4, '3M': 13, '6M': 26 },
    monthly: { '5D': 1, '1M': 1, '3M': 3, '6M': 6 },
  }[cadence][horizon];
  return { cadence, steps };
}

export function projectionDates(date: string, cadence: Cadence, steps: number, sessions: readonly string[]) {
  const estimated = cadence === 'daily' && sessions.length < steps;
  let day = date;
  const times = Array.from({length: steps}, (_, i) => {
    if (cadence === 'monthly') {
      const month = new Date(date.slice(0, 7) + '-01T12:00:00Z');
      month.setUTCMonth(month.getUTCMonth() + i + 1);
      day = month.toISOString().slice(0, 10);
    } else if (cadence === 'weekly') day = nextDate(day, 7);
    else if (!estimated) day = sessions[i];
    else {
      do { day = nextDate(day, 1); } while ([0, 6].includes(new Date(day).getUTCDay()));
    }
    return calendarTimeToUtc(day, '00:00') / 1000;
  });
  return { times, estimated };
}

const moves = 20;
const sampleLimit = 12;
const minimumSample = 3;
export const requiredBars = (steps: number) => moves + 1 + minimumSample * (moves + 1 + steps);

export interface ProjectedPrice { low: number; median: number; high: number }
export interface ProjectionPoint extends ProjectedPrice { time: number }
export interface Projection {
  anchor: number;
  cadence: Cadence;
  estimated: boolean;
  points: ProjectionPoint[];
  samples: number[];
}

// Match the shape at every scale from one to twenty bars. Divide by the
// window's RMS log move so the same shape can recur at a different price.
function volatility(log: number[], end: number) {
  let total = 0;
  for (let k = end - moves; k < end; k++) total += (log[k + 1] - log[k]) ** 2;
  return Math.sqrt(total / moves);
}

export function patternEnds(bars: readonly Candle[], steps: number) {
  if (!Number.isInteger(steps) || steps < 1 || bars.length < requiredBars(steps)) return [];
  const log = bars.map(b => Math.log(b.close));
  const last = bars.length - 1, current = volatility(log, last);
  if (!(current > 0) || !log.every(Number.isFinite)) return [];
  const candidates: { end: number; score: number }[] = [];
  const span = moves + 1 + steps;
  // Keep the entire forward path before the reference window. Only values
  // through the historical signal contribute to its ranking.
  for (let end = last - span; end >= moves; end--) {
    const past = volatility(log, end);
    if (!past) continue;
    let distance = 0;
    for (let k = 1; k <= moves; k++) {
      const recent = (log[last] - log[last - k]) / current;
      const previous = (log[end] - log[end - k]) / past;
      distance += (recent - previous) ** 2 / k;
    }
    candidates.push({ end, score: distance / moves + Math.log(past / current) ** 2 });
  }
  const ends: number[] = [];
  for (const { end } of candidates.sort((a, b) => a.score - b.score)) {
    if (ends.every(other => Math.abs(end - other) >= span)) ends.push(end);
    if (ends.length === sampleLimit) break;
  }
  return ends;
}

function percentile(sorted: number[], fraction: number) {
  const index = (sorted.length - 1) * fraction, lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

/** Rebase the realized returns after each selected pattern to the latest real close. */
export function projectPrices(bars: readonly Candle[], times: readonly number[]) {
  const ends = patternEnds(bars, times.length);
  if (ends.length < minimumSample) return null;
  const last = bars.at(-1)!;
  const points: ProjectionPoint[] = [{ time: last.time, low: last.close, median: last.close, high: last.close }];
  for (const [i, time] of times.entries()) {
    if (!(time > points.at(-1)!.time)) return null;
    const values = ends.map(end => last.close * (bars[end + i + 1].close / bars[end].close)).sort((a,b) => a - b);
    if (!values.every(value => value > 0 && Number.isFinite(value))) return null;
    points.push({ time, low: percentile(values, .25), median: percentile(values, .5), high: percentile(values, .75) });
  }
  return { points, anchor: last.time, samples: ends.map(end => bars[end].time) };
}
