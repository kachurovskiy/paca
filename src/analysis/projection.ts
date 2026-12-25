import { lowerBound } from '../core/bar-history';
import type { Timeframe } from '../core/types';
import { calendarTimeToUtc, nextDate, tradingDate } from '../core/exchange-session';
import type { Candle } from '../core/types';

export const horizons = { auto: 'Auto (max)', '5D': '5 days', '1M': '1 month', '3M': '3 months', '6M': '6 months' };
export type HorizonSetting = keyof typeof horizons;
export type Horizon = Exclude<HorizonSetting, 'auto'>;
export type Cadence = 'daily' | 'weekly' | 'monthly';
export function projectionSpec(timeframe: Timeframe, horizon: Horizon, continuous = false) {
  const cadence: Cadence = timeframe === '1Month' ? 'monthly' : timeframe === '1Week' ? 'weekly' : 'daily';
  const steps = {
    daily: continuous ? { '5D': 5, '1M': 30, '3M': 91, '6M': 183 } : { '5D': 5, '1M': 21, '3M': 63, '6M': 126 },
    weekly: { '5D': 1, '1M': 4, '3M': 13, '6M': 26 },
    monthly: { '5D': 1, '1M': 1, '3M': 3, '6M': 6 },
  }[cadence][horizon];
  return { cadence, steps };
}

export function projectionOptions(timeframe: Timeframe, setting: HorizonSetting, adjustVolatility = true, continuous = false) {
  const choices: Horizon[] = setting === 'auto' ? ['6M', '3M', '1M', '5D'] : [setting];
  return choices.filter(id => id !== '5D' || timeframe !== '1Month')
    .map(horizon => ({horizon, adjustVolatility, ...projectionSpec(timeframe, horizon, continuous)}));
}

/** Compute a single future slot without walking every date out to a distant cursor. */
export function estimatedDate(date: string, cadence: Cadence, steps: number) {
  if (cadence === 'monthly') {
    const month = new Date(date.slice(0, 7) + '-01T12:00:00Z');
    month.setUTCMonth(month.getUTCMonth() + steps);
    return month.toISOString().slice(0, 10);
  }
  if (cadence === 'weekly') return nextDate(date, 7 * steps);
  // Monday = 0. Treat a weekend start like Friday, so the first step is Monday.
  const day = (new Date(date).getUTCDay() + 6) % 7;
  const offset = Math.min(day, 4) + steps;
  return nextDate(date, offset + 2 * Math.floor(offset / 5) - day);
}

export function projectionDate(time: number, continuous: boolean) {
  return continuous ? new Date(time * 1000).toISOString().slice(0,10) : tradingDate(time * 1000);
}
export function sessionEnd(date: string, continuous: boolean) {
  return continuous ? Date.parse(date) / 1000 + 86400 : calendarTimeToUtc(date, '20:00') / 1000;
}

export function projectionDates(date: string, cadence: Cadence, steps: number, sessions: readonly string[], continuous = false) {
  const estimated = !continuous && cadence === 'daily' && sessions.length < steps;
  const times = Array.from({length: steps}, (_, i) => {
    if (continuous) return Date.parse(cadence === 'daily' ? nextDate(date,i+1) : estimatedDate(date,cadence,i+1)) / 1000;
    const day = cadence === 'daily' && !estimated ? sessions[i] : estimatedDate(date, cadence, i+1);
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
  horizon: Horizon;
  adjustVolatility: boolean;
  moveRms: number;
  steps: number;
  anchor: number;
  cadence: Cadence;
  estimated: boolean;
  points: ProjectionPoint[];
  samples: number[];
  comparison?: ReturnType<typeof compareProjection>;
}

/** Stop at the selected candle. Subsequent prices are only for scoring the forecast. */
export function projectionWindow(bars: readonly Candle[], anchor: number | undefined, steps: number, intraday: boolean, continuous = false) {
  const index = anchor === undefined ? bars.length - 1 : lowerBound(bars, anchor, b => b.time);
  const last = bars[index];
  if (!last || (anchor !== undefined && last.time !== anchor)) return;
  const history = intraday ? [last] : index === bars.length - 1 ? bars : bars.slice(0, index + 1);
  if (!intraday) return {history, actual: bars.slice(index + 1, index + 1 + steps)};

  // Intraday projections advance one trading day at a time. Find each day's
  // final displayed close without walking every minute in a long history.
  const actual: Candle[] = [];
  const nextDay = (bar: Candle) => {
    const boundary = sessionEnd(projectionDate(bar.time,continuous),continuous);
    return lowerBound(bars, boundary, b => b.time);
  };
  if (index < bars.length - 1) {
    let i = nextDay(last);
    while (i < bars.length && actual.length < steps) {
      i = nextDay(bars[i]);
      actual.push(bars[i - 1]);
    }
  }
  return {history, actual};
}

/** The anchor replaces its entire daily candle, whose later close was still unknown. */
export function historyThroughCandle(daily: readonly Candle[], anchor: Candle, continuous = false): Candle[] {
  const cutoff = Date.parse(projectionDate(anchor.time,continuous)) / 1000;
  return [...daily.slice(0, lowerBound(daily, cutoff, b => b.time)), anchor];
}

export function compareProjection(points: ProjectionPoint[], actual: readonly Candle[]) {
  const start = points[0].median;
  let inside = 0, total = 0;
  for (const [i, bar] of actual.entries()) {
    const point = points[i + 1];
    if (bar.close >= point.low && bar.close <= point.high) inside++;
    total += Math.abs(bar.close - point.median) / start * 100;
  }
  return {actual, inside, meanError: actual.length ? total / actual.length : null};
}

// Match the shape at every scale from one to twenty bars. Divide by the
// window's RMS log move so the same shape can recur at a different price.
function volatility(log: number[], end: number) {
  let total = 0;
  for (let k = end - moves; k < end; k++) total += (log[k + 1] - log[k]) ** 2;
  return Math.sqrt(total / moves);
}

interface Patterns { log: number[]; current: number; ends: number[] }

function matchPatterns(bars: readonly Candle[], steps: number): Patterns | undefined {
  if (!Number.isInteger(steps) || steps < 1 || bars.length < requiredBars(steps)) return;
  const log = bars.map(b => Math.log(b.close));
  const last = bars.length - 1, current = volatility(log, last);
  if (!(current > 0) || !log.every(Number.isFinite)) return;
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
  return {log, current, ends};
}

export function patternEnds(bars: readonly Candle[], steps: number) {
  return matchPatterns(bars, steps)?.ends ?? [];
}

function percentile(sorted: number[], fraction: number) {
  const index = (sorted.length - 1) * fraction, lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

/** Rebase the realized returns after each selected pattern to the latest real close. */
export function projectPrices(bars: readonly Candle[], times: readonly number[], adjustVolatility = true) {
  const match = matchPatterns(bars, times.length);
  return match ? pricesFromPatterns(bars, times, match, adjustVolatility) : null;
}

function pricesFromPatterns(bars: readonly Candle[], times: readonly number[], match: Patterns, adjustVolatility: boolean) {
  const {ends, log, current} = match;
  if (ends.length < minimumSample) return null;
  const cumulative = ends.map(() => 0);
  const last = bars.at(-1)!;
  const points: ProjectionPoint[] = [{ time: last.time, low: last.close, median: last.close, high: last.close }];
  for (const [i, time] of times.entries()) {
    if (!(time > points.at(-1)!.time)) return null;
    const values = ends.map((end, path) => {
      const prior = end + i;
      if (!adjustVolatility) return last.close * (bars[prior + 1].close / bars[end].close);
      // Normalize each historical move with the 20 moves BEFORE it. The target
      // stays fixed at the forecast start, even in a historical comparison.
      const past = volatility(log, prior);
      const scale = past > 0 ? Math.max(1 / 3, Math.min(3, current / past)) : 1;
      cumulative[path] += (log[prior + 1] - log[prior]) * scale;
      return last.close * Math.exp(cumulative[path]);
    }).sort((a,b) => a - b);
    if (!values.every(value => value > 0 && Number.isFinite(value))) return null;
    points.push({ time, low: percentile(values, .25), median: percentile(values, .5), high: percentile(values, .75) });
  }
  return { points, anchor: last.time, moveRms: current, samples: ends.map(end => bars[end].time) };
}

/** Choose the horizon from training data alone. Past overlays stop at the last observed close. */
export function forecast(history: readonly Candle[], options: ReturnType<typeof projectionOptions>, actual?: readonly Candle[],
  extend?: (remaining: number) => ReturnType<typeof projectionDates>): Projection | undefined {
  for (const option of options) {
    const match = matchPatterns(history, option.steps);
    if (!match || match.ends.length < minimumSample) continue;
    const observed = actual?.slice(0, option.steps);
    const remaining = option.steps - (observed?.length ?? 0);
    const future = remaining ? extend?.(remaining) : undefined;
    const times = [...(observed ?? []).map(b => b.time), ...(future?.times ?? [])];
    if (!times.length) return;
    const result = pricesFromPatterns(history, times, match, option.adjustVolatility);
    if (result) return {...result, ...option, estimated: future?.estimated ?? false,
      comparison: observed && compareProjection(result.points, observed)};
  }
  return undefined;
}

export const maxTrials = 100;
export const minTrials = 5;

export interface ProjectionTrial {
  start: number;
  end: number;
  predicted: number;
  realized: number;
  inside: boolean;
}

/**
 * Work backwards over disjoint return periods. The final candle is the current
 * projection anchor and may be unfinished. Even the latest test ends before it.
 * Yield after each attempt so the UI can give control back to the chart.
 */
export function* projectionTrials(history: readonly Candle[], steps: number, adjustVolatility = true): Generator<ProjectionTrial | null> {
  if (!Number.isInteger(steps) || steps < 1) return;
  const last = history.length - 2;
  for (let n = 0; n < maxTrials; n++) {
    const end = last - n * steps, start = end - steps;
    if (start + 1 < requiredBars(steps)) break;
    const training = history.slice(0, start + 1);
    const times = history.slice(start + 1, end + 1).map(bar => bar.time);
    const point = projectPrices(training, times, adjustVolatility)?.points[steps];
    const base = history[start].close, close = history[end].close;
    if (!point || !Number.isFinite(close) || close <= 0) {
      yield null;
      continue;
    }
    yield {
      start: history[start].time, end: point.time,
      predicted: 100 * (point.median - base) / base,
      realized: 100 * (close - base) / base,
      inside: close >= point.low && close <= point.high,
    };
  }
}

/** Endpoint return errors in percentage points, paired with a zero-return forecast. */
export function projectionSkill(trials: readonly (ProjectionTrial | null)[]) {
  const valid = trials.filter(t => t !== null);
  const count = valid.length;
  let error = 0, baseline = 0, correct = 0, directional = 0, inside = 0;
  for (const trial of valid) {
    error += Math.abs(trial.predicted - trial.realized);
    baseline += Math.abs(trial.realized);
    if (trial.predicted !== 0 && trial.realized !== 0) {
      directional++;
      if (Math.sign(trial.predicted) === Math.sign(trial.realized)) correct++;
    }
    if (trial.inside) inside++;
  }
  return {
    count, skipped: trials.length - count, start: valid.at(-1)?.start, end: valid[0]?.end,
    modelError: count ? error / count : null, flatError: count ? baseline / count : null,
    skill: count >= minTrials && baseline > 0 ? 100 * (1 - error / baseline) : null,
    correct, directional, inside,
  };
}

export type ProjectionSkill = ReturnType<typeof projectionSkill>;
