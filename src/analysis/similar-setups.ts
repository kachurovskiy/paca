import type { Candle } from '../core/types';
import { analyzeTrend, setupStop, type TradePlan } from './trade-plan';

const lookback = 21;
export const holdingPeriod = 10;
const windowSize = lookback + holdingPeriod;
export const minimumBars = windowSize + lookback;
const maxMatches = 5;

export interface SetupMatch {
  time: number;
  entryTime: number;
  exitTime: number;
  entry: number;
  stop: number;
  exit: number;
  held: number;
  reason: 'stop' | 'gap' | 'close';
  percent: number;
}

// Compare the path in units of its own mean true range, independent of price
// level. The oldest close is used only as the base for the first move.
function pattern(bars: readonly Candle[], end: number) {
  const { close, open } = bars[end];
  let total = 0, low = Infinity, high = -Infinity;
  for (let i = end; i > end - lookback + 1; i--) {
    const prev = bars[i - 1].close, bar = bars[i];
    total += Math.max(bar.high, prev) - Math.min(bar.low, prev);
    if (i > end - 5) {
      low = Math.min(low, bar.low);
      high = Math.max(high, bar.high);
    }
  }
  const range = total / (lookback - 1);
  if (!(range > 0) || !(close > 0)) return null;
  const moves = [(close - open) / range, (high - close) / range, (close - low) / range];
  for (const n of [1, 3, 5, 10, 20]) moves.push((close - bars[end - n].close) / range);
  return { volatility: range / close, moves };
}

function closest(bars: readonly Candle[]) {
  const current = pattern(bars, bars.length - 1);
  if (!current) return [];
  const candidates: { index: number; score: number }[] = [];
  // Reserve the entire current pattern and a complete outcome window.
  // Never score a candle by what happened after it.
  for (let i = bars.length - windowSize - 1; i >= lookback - 1; i--) {
    const past = pattern(bars, i);
    if (!past) continue;
    const ratio = past.volatility / current.volatility;
    if (ratio > 1.5 || ratio < 1 / 1.5) continue;
    let squared = 0;
    for (let j = 0; j < current.moves.length; j++) {
      const delta = current.moves[j] - past.moves[j];
      if (Math.abs(delta) > 1) { squared = Infinity; break; }
      squared += delta * delta;
    }
    const error = squared / current.moves.length;
    // Require a root-mean-square difference of at most half a range.
    if (error <= 0.25) candidates.push({ index: i, score: error + Math.log(ratio) ** 2 });
  }
  const chosen: number[] = [];
  for (const { index } of candidates.sort((a, b) => a.score - b.score)) {
    if (chosen.every(other => Math.abs(index - other) >= windowSize)) chosen.push(index);
    if (chosen.length === maxMatches) break;
  }
  return chosen;
}

function simulate(bars: readonly Candle[], index: number, side: TradePlan['side']): SetupMatch | null {
  const signal = analyzeTrend(bars, side, index + 1);
  if ('reason' in signal) return null;
  const { time: entryTime, open: entry } = bars[index + 1];
  const stop = setupStop(signal, entry, entry);
  if (!stop) return null;
  const long = side === 'buy';
  for (let held = 1; held <= holdingPeriod; held++) {
    const bar = bars[index + held];
    const gap = long ? bar.open < stop : bar.open > stop;
    const hit = long ? bar.low <= stop : bar.high >= stop;
    if (!hit && held < holdingPeriod) continue;
    const exit = gap ? bar.open : hit ? stop : bar.close;
    const percent = (long ? exit - entry : entry - exit) / entry * 100;
    return { time: signal.time, entryTime, exitTime: bar.time, entry, stop, exit, held, percent,
      reason: gap ? 'gap' : hit ? 'stop' : 'close' };
  }
  return null;
}

export function similarSetups(bars: readonly Candle[], side: TradePlan['side']): SetupMatch[] {
  if (bars.length < minimumBars) return [];
  return closest(bars).map(index => simulate(bars, index, side)).filter(match => match !== null);
}
