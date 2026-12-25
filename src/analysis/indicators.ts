// Wickline numerical indicators. MIT, see THIRD_PARTY_NOTICES.md.
import type { Candle } from '../core/types';
const isNum = Number.isFinite;
const DAY = 86400;

export const nanArray = (n: number) => new Array<number>(n).fill(NaN);
export const pick = (bars: readonly Candle[], key: keyof Candle) => bars.map((b) => b[key]);

export const SOURCES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'];
export function source(bars: readonly Candle[], name = 'close') {
  switch (name) {
    case 'hl2': return bars.map((b) => (b.high + b.low) / 2);
    case 'hlc3': return bars.map((b) => (b.high + b.low + b.close) / 3);
    case 'ohlc4': return bars.map((b) => (b.open + b.high + b.low + b.close) / 4);
    case 'open': case 'high': case 'low': case 'volume': return pick(bars, name);
    default: return pick(bars, 'close');
  }
}

export function sma(src: number[], len: number) {
  const out = nanArray(src.length);
  let sum = 0, count = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!isNum(v)) { sum = 0; count = 0; continue; }
    sum += v; count++;
    if (count > len) { sum -= src[i - len]; count = len; }
    if (count === len) out[i] = sum / len;
  }
  return out;
}

/** Exponential average seeded with an SMA. alpha defaults to 2/(len+1); 1/len gives Wilder's RMA. */
export function ema(src: number[], len: number, alpha = 2 / (len + 1)) {
  const out = nanArray(src.length);
  let prev = NaN, sum = 0, count = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!isNum(v)) continue;
    if (!isNum(prev)) {
      sum += v; count++;
      if (count === len) { prev = sum / len; out[i] = prev; }
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

export const rma = (src: number[], len: number) => ema(src, len, 1 / len);

export function wma(src: number[], len: number) {
  const out = nanArray(src.length);
  const denom = (len * (len + 1)) / 2;
  for (let i = len - 1; i < src.length; i++) {
    let s = 0, ok = true;
    for (let j = 0; j < len; j++) {
      const v = src[i - j];
      if (!isNum(v)) { ok = false; break; }
      s += v * (len - j);
    }
    if (ok) out[i] = s / denom;
  }
  return out;
}

/** Rolling sum; NaN while the window holds a missing value. */
export function sum(src: number[], len: number) {
  const out = nanArray(src.length);
  let s = 0, bad = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (isNum(v)) s += v; else bad++;
    if (i >= len) { const o = src[i - len]; if (isNum(o)) s -= o; else bad--; }
    if (i >= len - 1 && !bad) out[i] = s;
  }
  return out;
}

export function stdev(src: number[], len: number) {
  const out = nanArray(src.length);
  let s = 0, sq = 0, bad = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (isNum(v)) { s += v; sq += v * v; } else bad++;
    if (i >= len) { const o = src[i - len]; if (isNum(o)) { s -= o; sq -= o * o; } else bad--; }
    if (i >= len - 1 && !bad) out[i] = Math.sqrt(Math.max(sq / len - (s / len) ** 2, 0));
  }
  return out;
}

/**
 * The highest (max) or lowest value of each window of len bars, skipping gaps; NaN before the
 * first full window and where a window has no values. O(n): a monotonic deque of indexes whose
 * front is the window's extreme (each index goes in and out once).
 */
function rollingExtreme(src: number[], len: number, max: boolean) {
  const n = src.length;
  const out = nanArray(n);
  len = Number(len);
  if (!Number.isInteger(len) || len < 1) return out; // no whole window: nothing to report
  const q = new Int32Array(n); // indexes, oldest first; their values strictly decrease (max) / increase (min)
  let h = 0, t = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i];
    if (isNum(x)) {
      // Older values this one beats (or ties) can never be the extreme again.
      if (max) while (t > h && src[q[t - 1]] <= x) t--;
      else while (t > h && src[q[t - 1]] >= x) t--;
      q[t++] = i;
    }
    while (t > h && q[h] <= i - len) h++; // slid out of the window
    if (i >= len - 1 && t > h) out[i] = src[q[h]];
  }
  return out;
}
export const highest = (src: number[], len: number) => rollingExtreme(src, len, true);
export const lowest = (src: number[], len: number) => rollingExtreme(src, len, false);

/** Bars since the highest (or lowest) value within the last len+1 bars. */
export function barsSinceExtreme(src: number[], len: number, better: (a: number, b: number) => boolean) {
  const out = nanArray(src.length);
  for (let i = len; i < src.length; i++) {
    let best = src[i], at = 0;
    for (let j = 1; j <= len; j++) if (better(src[i - j], best)) { best = src[i - j]; at = j; }
    out[i] = at;
  }
  return out;
}

export const change = (src: number[], len = 1) => src.map((v, i) => (i >= len ? v - src[i - len] : NaN));
export const mom = change;
export const roc = (src: number[], len: number) => src.map((v, i) => (i >= len && src[i - len] ? (100 * (v - src[i - len])) / src[i - len] : NaN));

export function cum(src: number[]) {
  let s = 0;
  return src.map((v) => (s += isNum(v) ? v : 0));
}

export const shift = (src: number[], k: number) => src.map((_, i) => (i - k >= 0 && i - k < src.length ? src[i - k] : NaN));

export function linreg(src: number[], len: number, offset = 0) {
  const out = nanArray(src.length);
  const sx = (len * (len - 1)) / 2;
  const sxx = ((len - 1) * len * (2 * len - 1)) / 6;
  for (let i = len - 1; i < src.length; i++) {
    let sy = 0, sxy = 0, ok = true;
    for (let j = 0; j < len; j++) {
      const y = src[i - len + 1 + j];
      if (!isNum(y)) { ok = false; break; }
      sy += y; sxy += j * y;
    }
    if (!ok) continue;
    const slope = (len * sxy - sx * sy) / (len * sxx - sx * sx);
    const intercept = (sy - slope * sx) / len;
    out[i] = intercept + slope * (len - 1 - offset);
  }
  return out;
}

export function hma(src: number[], len: number) {
  const half = wma(src, Math.max(1, Math.round(len / 2)));
  const full = wma(src, len);
  return wma(half.map((v, i) => 2 * v - full[i]), Math.max(1, Math.round(Math.sqrt(len))));
}

export function dema(src: number[], len: number) {
  const e1 = ema(src, len), e2 = ema(e1, len);
  return e1.map((v, i) => 2 * v - e2[i]);
}

export function tema(src: number[], len: number) {
  const e1 = ema(src, len), e2 = ema(e1, len), e3 = ema(e2, len);
  return e1.map((v, i) => 3 * v - 3 * e2[i] + e3[i]);
}

export function vwma(src: number[], vol: number[], len: number) {
  const num = sma(src.map((v, i) => v * vol[i]), len);
  const den = sma(vol, len);
  return num.map((v, i) => (den[i] ? v / den[i] : NaN));
}

export function alma(src: number[], len: number, offset = 0.85, sigma = 6) {
  const out = nanArray(src.length);
  const m = offset * (len - 1), s = len / sigma;
  const w = Array.from({ length: len }, (_, j) => Math.exp(-((j - m) ** 2) / (2 * s * s)));
  const norm = w.reduce((a, b) => a + b, 0);
  for (let i = len - 1; i < src.length; i++) {
    let acc = 0, ok = true;
    for (let j = 0; j < len; j++) {
      const v = src[i - len + 1 + j];
      if (!isNum(v)) { ok = false; break; }
      acc += v * w[j];
    }
    if (ok) out[i] = acc / norm;
  }
  return out;
}

export function rsi(src: number[], len: number) {
  const gain = src.map((v, i) => (i === 0 ? NaN : Math.max(v - src[i - 1], 0)));
  const loss = src.map((v, i) => (i === 0 ? NaN : Math.max(src[i - 1] - v, 0)));
  const ag = rma(gain, len), al = rma(loss, len);
  return ag.map((g, i) => (!isNum(g) ? NaN : al[i] === 0 ? 100 : 100 - 100 / (1 + g / al[i])));
}

export function macd(src: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(src, fast), s = ema(src, slow);
  const m = f.map((v, i) => v - s[i]);
  const sig = ema(m, signal);
  return { macd: m, signal: sig, hist: m.map((v, i) => v - sig[i]) };
}

export function bb(src: number[], len = 20, mult = 2) {
  const basis = sma(src, len), dev = stdev(src, len);
  return { basis, upper: basis.map((b, i) => b + mult * dev[i]), lower: basis.map((b, i) => b - mult * dev[i]) };
}

/** Raw stochastic %K of src within the high/low range of the last len bars. */
export function stoch(src: number[], high: number[], low: number[], len: number) {
  const hh = highest(high, len), ll = lowest(low, len);
  return src.map((v, i) => (hh[i] === ll[i] ? 50 : (100 * (v - ll[i])) / (hh[i] - ll[i])));
}

export function cci(src: number[], len: number) {
  const ma = sma(src, len);
  return src.map((v, i) => {
    if (!isNum(ma[i])) return NaN;
    let md = 0;
    for (let j = 0; j < len; j++) md += Math.abs(src[i - j] - ma[i]);
    md /= len;
    return md ? (v - ma[i]) / (0.015 * md) : 0;
  });
}

export function tr(bars: readonly Candle[]) {
  return bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
}

export const atr = (bars: readonly Candle[], len: number) => rma(tr(bars), len);

export function mfi(bars: readonly Candle[], len: number) {
  const tp = source(bars, 'hlc3');
  const pos = tp.map((v, i) => (i > 0 && v > tp[i - 1] ? v * bars[i].volume : 0));
  const neg = tp.map((v, i) => (i > 0 && v < tp[i - 1] ? v * bars[i].volume : 0));
  const sp = sum(pos, len), sn = sum(neg, len);
  return sp.map((p, i) => (!isNum(p) ? NaN : sn[i] === 0 ? 100 : 100 - 100 / (1 + p / sn[i])));
}

export function obv(bars: readonly Candle[]) {
  let s = 0;
  return bars.map((b, i) => (s += i === 0 ? 0 : Math.sign(b.close - bars[i - 1].close) * b.volume));
}

export function wpr(bars: readonly Candle[], len: number) {
  const hh = highest(pick(bars, 'high'), len), ll = lowest(pick(bars, 'low'), len);
  return bars.map((b, i) => (hh[i] === ll[i] ? -50 : (-100 * (hh[i] - b.close)) / (hh[i] - ll[i])));
}

export function dmi(bars: readonly Candle[], diLen = 14, adxLen = 14) {
  const plusDM = bars.map((b, i) => {
    if (i === 0) return NaN;
    const up = b.high - bars[i - 1].high, down = bars[i - 1].low - b.low;
    return up > down && up > 0 ? up : 0;
  });
  const minusDM = bars.map((b, i) => {
    if (i === 0) return NaN;
    const up = b.high - bars[i - 1].high, down = bars[i - 1].low - b.low;
    return down > up && down > 0 ? down : 0;
  });
  const trur = rma(tr(bars), diLen);
  const plus = rma(plusDM, diLen).map((v, i) => (100 * v) / trur[i]);
  const minus = rma(minusDM, diLen).map((v, i) => (100 * v) / trur[i]);
  const dx = plus.map((p, i) => { const s = p + minus[i]; return Math.abs(p - minus[i]) / (s === 0 ? 1 : s); });
  return { plus, minus, adx: rma(dx, adxLen).map((v) => 100 * v) };
}

export function supertrend(bars: readonly Candle[], factor = 3, len = 10) {
  const a = atr(bars, len);
  const value = nanArray(bars.length), direction = nanArray(bars.length);
  let fu = NaN, fl = NaN, dir = 1;
  for (let i = 0; i < bars.length; i++) {
    if (!isNum(a[i])) continue;
    const b = bars[i];
    const hl2 = (b.high + b.low) / 2;
    const bu = hl2 + factor * a[i], bl = hl2 - factor * a[i];
    const pc = i > 0 ? bars[i - 1].close : b.close;
    const nfu = !isNum(fu) || bu < fu || pc > fu ? bu : fu;
    const nfl = !isNum(fl) || bl > fl || pc < fl ? bl : fl;
    if (isNum(fu)) {
      if (dir === -1 && b.close > nfu) dir = 1;
      else if (dir === 1 && b.close < nfl) dir = -1;
    }
    fu = nfu; fl = nfl;
    value[i] = dir === 1 ? fl : fu;
    direction[i] = dir;
  }
  return { value, direction };
}

/** VWAP that restarts every day (bar times are in exchange/local time). */
export function vwap(bars: readonly Candle[]) {
  const out = nanArray(bars.length);
  let day: number | null = null, pv = 0, vol = 0;
  bars.forEach((b, i) => {
    const d = Math.floor(b.time / DAY);
    if (d !== day) { day = d; pv = 0; vol = 0; }
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * b.volume; vol += b.volume;
    out[i] = vol > 0 ? pv / vol : tp;
  });
  return out;
}

export function psar(bars: readonly Candle[], start = 0.02, inc = 0.02, max = 0.2) {
  const n = bars.length;
  const out = nanArray(n), dir = nanArray(n);
  if (n < 2) return { sar: out, dir };
  let up = bars[1].close >= bars[0].close;
  let ep = up ? bars[0].high : bars[0].low;
  let sar = up ? bars[0].low : bars[0].high;
  let af = start;
  for (let i = 1; i < n; i++) {
    const b = bars[i], p1 = bars[i - 1], p2 = bars[Math.max(0, i - 2)];
    sar += af * (ep - sar);
    if (up) {
      sar = Math.min(sar, p1.low, p2.low);
      if (b.low < sar) { up = false; sar = ep; ep = b.low; af = start; }
      else if (b.high > ep) { ep = b.high; af = Math.min(af + inc, max); }
    } else {
      sar = Math.max(sar, p1.high, p2.high);
      if (b.high > sar) { up = true; sar = ep; ep = b.high; af = start; }
      else if (b.low < ep) { ep = b.low; af = Math.min(af + inc, max); }
    }
    out[i] = sar;
    dir[i] = up ? 1 : -1;
  }
  return { sar: out, dir };
}

export const crossover = (a: number[], b: number[] | number) => a.map((v, i) => {
  const bv = Array.isArray(b) ? b[i] : b, bp = Array.isArray(b) ? b[i - 1] : b;
  return i > 0 && v > bv && a[i - 1] <= bp;
});
export const crossunder = (a: number[], b: number[] | number) => a.map((v, i) => {
  const bv = Array.isArray(b) ? b[i] : b, bp = Array.isArray(b) ? b[i - 1] : b;
  return i > 0 && v < bv && a[i - 1] >= bp;
});
export const cross = (a: number[], b: number[] | number) => crossover(a, b).map((x, i) => x || crossunder(a, b)[i]);

/** Price at pivot-high bars (higher than `left` bars before and `right` bars after), NaN elsewhere. */
export function pivothigh(src: number[], left = 5, right = 5) {
  return src.map((v, i) => {
    if (i < left || i + right >= src.length) return NaN;
    for (let j = 1; j <= left; j++) if (!(v > src[i - j])) return NaN;
    for (let j = 1; j <= right; j++) if (!(v >= src[i + j])) return NaN;
    return v;
  });
}
export function pivotlow(src: number[], left = 5, right = 5) {
  return src.map((v, i) => {
    if (i < left || i + right >= src.length) return NaN;
    for (let j = 1; j <= left; j++) if (!(v < src[i - j])) return NaN;
    for (let j = 1; j <= right; j++) if (!(v <= src[i + j])) return NaN;
    return v;
  });
}

// --- more averages, oscillators and bar-based studies --------------------------------

/** highest/lowest of a derived series: NaN until the whole window holds values. */
const fullWindow = (out: number[], src: number[], len: number) => out.map((v, i) => (i >= len - 1 && isNum(src[i - len + 1]) ? v : NaN));
/** Symmetric 4-bar weighted average (1, 2, 2, 1) / 6. */
const swma = (src: number[]) => src.map((v, i) => (i >= 3 ? (v + 2 * src[i - 1] + 2 * src[i - 2] + src[i - 3]) / 6 : NaN));
/** Up and down parts of a change series, NaN where the change is missing. */
const ups = (ch: number[]) => ch.map((v) => (isNum(v) ? Math.max(v, 0) : NaN));
const downs = (ch: number[]) => ch.map((v) => (isNum(v) ? Math.max(-v, 0) : NaN));

/** Kaufman's efficiency ratio: net change over the sum of bar-to-bar changes, 0–1. */
export function er(src: number[], len = 10) {
  const net = change(src, len), path = sum(change(src).map(Math.abs), len);
  return net.map((d, i) => (!isNum(d) || !isNum(path[i]) ? NaN : path[i] ? Math.abs(d) / path[i] : 0));
}

/** Kaufman Adaptive Moving Average; seeded with the close before the first full window. */
export function kama(src: number[], len = 10, fast = 2, slow = 30) {
  const e = er(src, len), f = 2 / (fast + 1), s = 2 / (slow + 1);
  const out = nanArray(src.length);
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    if (!isNum(e[i])) continue;
    if (!isNum(prev)) prev = src[i - 1];
    prev += (e[i] * (f - s) + s) ** 2 * (src[i] - prev);
    out[i] = prev;
  }
  return out;
}

/** Zero-lag EMA: EMA of 2 × price − price (len − 1) / 2 bars ago. */
export function zlema(src: number[], len = 20) {
  const lag = Math.floor((len - 1) / 2);
  return ema(src.map((v, i) => (i >= lag ? 2 * v - src[i - lag] : NaN)), len);
}

/** Tillson T3: six chained EMAs combined with the volume factor. */
export function t3(src: number[], len = 5, v = 0.7) {
  const e1 = ema(src, len), e2 = ema(e1, len), e3 = ema(e2, len), e4 = ema(e3, len), e5 = ema(e4, len), e6 = ema(e5, len);
  const c1 = -(v ** 3), c2 = 3 * v * v + 3 * v ** 3, c3 = -6 * v * v - 3 * v - 3 * v ** 3, c4 = 1 + 3 * v + v ** 3 + 3 * v * v;
  return e6.map((x, i) => c1 * x + c2 * e5[i] + c3 * e4[i] + c4 * e3[i]);
}

/** McGinley Dynamic, seeded with an SMA; a step never overshoots the price. */
export function mcginley(src: number[], len = 14) {
  const out = nanArray(src.length), seed = sma(src, len);
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!isNum(v)) continue;
    if (!isNum(prev)) { if (isNum(seed[i])) out[i] = prev = seed[i]; continue; }
    const d = len * (prev ? v / prev : NaN) ** 4;
    prev += (d > 0 && isNum(d) ? Math.min(1, 1 / d) : 1) * (v - prev);
    out[i] = prev;
  }
  return out;
}

/** Chande's VIDYA: an EMA whose speed scales with the absolute CMO; seeded with an SMA. */
export function vidya(src: number[], len = 9, cmoLen = 9) {
  const ch = change(src), up = sum(ups(ch), cmoLen), dn = sum(downs(ch), cmoLen);
  const out = nanArray(src.length), seed = sma(src, len), a = 2 / (len + 1);
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    if (!isNum(up[i]) || !isNum(src[i])) continue;
    const k = up[i] + dn[i] ? Math.abs(up[i] - dn[i]) / (up[i] + dn[i]) : 0;
    if (!isNum(prev)) { if (isNum(seed[i])) out[i] = prev = seed[i]; continue; }
    prev += a * k * (src[i] - prev);
    out[i] = prev;
  }
  return out;
}

/** Triangular moving average (an SMA of an SMA). */
export const trima = (src: number[], len = 20) => sma(sma(src, Math.floor(len / 2) + 1), Math.ceil(len / 2));

/** Least-squares line over each window: end value, slope per bar and standard error. */
function regression(src: number[], len: number) {
  const n = src.length, value = nanArray(n), slope = nanArray(n), se = nanArray(n);
  if (len < 2) return { value, slope, se };
  const sx = (len * (len - 1)) / 2, sxx = ((len - 1) * len * (2 * len - 1)) / 6, den = len * sxx - sx * sx;
  for (let i = len - 1; i < n; i++) {
    const ref = src[i]; // centre on the last value for precision
    let sy = 0, syy = 0, sxy = 0, ok = isNum(ref);
    for (let j = 0; j < len && ok; j++) {
      const y = src[i - len + 1 + j] - ref;
      if (!isNum(y)) { ok = false; break; }
      sy += y; syy += y * y; sxy += j * y;
    }
    if (!ok) continue;
    const b = (len * sxy - sx * sy) / den, a = (sy - b * sx) / len;
    value[i] = ref + a + b * (len - 1);
    slope[i] = b;
    if (len > 2) se[i] = Math.sqrt(Math.max(syy - a * sy - b * sxy, 0) / (len - 2));
  }
  return { value, slope, se };
}
export const linregSlope = (src: number[], len = 20) => regression(src, len).slope;

/** Standard error bands: linear regression ± mult × standard error, both smoothed by an SMA. */
export function stderrBands(src: number[], len = 21, mult = 2, smooth = 3) {
  const { value, se } = regression(src, len);
  return {
    basis: sma(value, smooth),
    upper: sma(value.map((v, i) => v + mult * se[i]), smooth),
    lower: sma(value.map((v, i) => v - mult * se[i]), smooth),
  };
}

/** Percentage price oscillator: MACD as a percent of the slow EMA. */
export function ppo(src: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(src, fast), s = ema(src, slow);
  const p = f.map((v, i) => (s[i] ? (100 * (v - s[i])) / s[i] : NaN));
  const sig = ema(p, signal);
  return { ppo: p, signal: sig, hist: p.map((v, i) => v - sig[i]) };
}

/** Pring's Know Sure Thing: weighted sum of four smoothed ROCs, with an SMA signal. */
export function kst(src: number[], r1 = 10, r2 = 15, r3 = 20, r4 = 30, s1 = 10, s2 = 10, s3 = 10, s4 = 15, signal = 9) {
  const a = sma(roc(src, r1), s1), b = sma(roc(src, r2), s2), c = sma(roc(src, r3), s3), d = sma(roc(src, r4), s4);
  const k = a.map((v, i) => v + 2 * b[i] + 3 * c[i] + 4 * d[i]);
  return { kst: k, signal: sma(k, signal) };
}

/** Schaff Trend Cycle: a MACD put through two smoothed stochastics, 0–100. */
export function stc(src: number[], len = 10, fast = 23, slow = 50, factor = 0.5) {
  const es = ema(src, slow), m = ema(src, fast).map((v, i) => v - es[i]);
  const stage = (x: number[]) => {
    const lo = lowest(x, len), hi = highest(x, len), out = nanArray(x.length);
    let f = NaN, pf = NaN;
    for (let i = 0; i < x.length; i++) {
      if (!isNum(x[i]) || !isNum(x[i - len + 1])) continue;
      const r = hi[i] - lo[i];
      if (r > 0) f = (100 * (x[i] - lo[i])) / r;
      if (!isNum(f)) continue;
      pf = isNum(pf) ? pf + factor * (f - pf) : f;
      out[i] = pf;
    }
    return out;
  };
  return stage(stage(m));
}

/** Z-score: distance from the SMA in standard deviations. */
export function zscore(src: number[], len = 20) {
  const m = sma(src, len), s = stdev(src, len);
  return src.map((v, i) => (!isNum(m[i]) ? NaN : s[i] ? (v - m[i]) / s[i] : 0));
}

/** Ehlers' Laguerre RSI, 0–1. The filter starts at the first price, and the first 3 bars are left empty. */
export function laguerreRsi(src: number[], gamma = 0.5) {
  const out = nanArray(src.length), g = gamma;
  let l0 = NaN, l1 = NaN, l2 = NaN, l3 = NaN, prev = NaN, seen = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (!isNum(v)) continue;
    if (!isNum(l0)) { l0 = l1 = l2 = l3 = v; seen = 1; continue; }
    const p0 = l0, p1 = l1, p2 = l2;
    l0 = (1 - g) * v + g * p0;
    l1 = -g * l0 + p0 + g * p1;
    l2 = -g * l1 + p1 + g * p2;
    l3 = -g * l2 + p2 + g * l3;
    const d = [l0 - l1, l1 - l2, l2 - l3];
    const cu = d.reduce((s, x) => s + Math.max(x, 0), 0), cd = d.reduce((s, x) => s + Math.max(-x, 0), 0);
    if (cu + cd) prev = cu / (cu + cd);
    if (++seen > 3) out[i] = prev;
  }
  return out;
}

/** Consecutive up (positive) or down (negative) bars; 0 when unchanged. */
export function streak(src: number[]) {
  let s = 0;
  return src.map((v, i) => {
    const p = src[i - 1];
    if (!isNum(v) || !isNum(p)) return (s = 0);
    s = v > p ? Math.max(s, 0) + 1 : v < p ? Math.min(s, 0) - 1 : 0;
    return s;
  });
}

/** Percent of the previous len values that are below the current one, 0–100. */
export function percentrank(src: number[], len: number) {
  const out = nanArray(src.length);
  if (Number.isInteger(len) && len >= 24) { // shorter: the plain scan below is quicker
    // The previous len values kept sorted (gaps counted, not kept): a binary search counts those
    // below, instead of comparing with each of them.
    const win = new Float64Array(len);
    let size = 0, bad = 0;
    const below = (v: number) => { // values < v
      let lo = 0, hi = size;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (win[mid] < v) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const add = (x: number) => {
      if (!isNum(x)) { bad++; return; }
      const at = below(x);
      win.copyWithin(at + 1, at, size);
      win[at] = x;
      size++;
    };
    const drop = (x: number) => {
      if (!isNum(x)) { bad--; return; }
      const at = below(x); // an equal value
      win.copyWithin(at, at + 1, size);
      size--;
    };
    for (let i = 0; i < Math.min(len, src.length); i++) add(src[i]);
    for (let i = len; i < src.length; i++) {
      const v = src[i], o = src[i - len];
      const at = isNum(v) ? below(v) : 0;
      if (!bad && isNum(v)) out[i] = (100 * at) / len;
      if (!isNum(v) || !isNum(o)) { drop(o); add(v); continue; }
      // o leaves and v comes in: only the values between their places move, by one.
      const from = below(o);
      if (at > from) {
        for (let k = from; k < at - 1; k++) win[k] = win[k + 1];
        win[at - 1] = v;
      } else {
        for (let k = from; k > at; k--) win[k] = win[k - 1];
        win[at] = v;
      }
    }
    return out;
  }
  for (let i = len; i < src.length; i++) {
    const v = src[i];
    if (!isNum(v)) continue;
    let below = 0, ok = true;
    for (let j = 1; j <= len; j++) {
      const x = src[i - j];
      if (!isNum(x)) { ok = false; break; }
      if (x < v) below++;
    }
    if (ok) out[i] = (100 * below) / len;
  }
  return out;
}

/** Connors RSI: average of RSI, RSI of the up/down streak and the percent rank of the 1-bar ROC. */
export function connorsRsi(src: number[], rsiLen = 3, streakLen = 2, rankLen = 100) {
  const a = rsi(src, rsiLen), b = rsi(streak(src), streakLen), c = percentrank(roc(src, 1), rankLen);
  return a.map((v, i) => (v + b[i] + c[i]) / 3);
}

/** Dorsey's Relative Volatility Index: RSI-style ratio of standard deviations on up vs down bars. */
export function rvi(src: number[], len = 10, smooth = 14) {
  const sd = stdev(src, len), ch = change(src);
  const u = sd.map((s, i) => (isNum(s) && isNum(ch[i]) ? (ch[i] > 0 ? s : 0) : NaN));
  const d = sd.map((s, i) => (isNum(s) && isNum(ch[i]) ? (ch[i] < 0 ? s : 0) : NaN));
  const au = rma(u, smooth), ad = rma(d, smooth);
  return au.map((v, i) => (!isNum(v) ? NaN : v + ad[i] ? (100 * v) / (v + ad[i]) : 50));
}

/** Vertical Horizontal Filter: close range over the sum of close-to-close moves. */
export function vhf(src: number[], len = 28) {
  const hh = highest(src, len), ll = lowest(src, len), path = sum(change(src).map(Math.abs), len);
  return path.map((p, i) => (!isNum(p) ? NaN : p ? (hh[i] - ll[i]) / p : 0));
}

/** Hannula's Polarized Fractal Efficiency, −100 to 100, EMA-smoothed. */
export function pfe(src: number[], len = 10, smooth = 5) {
  const raw = src.map((v, i) => {
    if (i < len) return NaN;
    const d = v - src[i - len];
    let path = 0;
    for (let j = 0; j < len; j++) path += Math.sqrt((src[i - j] - src[i - j - 1]) ** 2 + 1);
    return path ? (Math.sign(d) * 100 * Math.sqrt(d * d + len * len)) / path : NaN;
  });
  return ema(raw, smooth);
}

/** Ulcer Index: root-mean-square percent drawdown from the rolling high. */
export function ulcer(src: number[], len = 14) {
  const mx = highest(src, len);
  const dd = src.map((v, i) => (isNum(mx[i]) && mx[i] ? ((100 * (v - mx[i])) / mx[i]) ** 2 : NaN));
  return sum(dd, len).map((s) => Math.sqrt(s / len));
}

// Bar-based (exposed to scripts under TA.bars)

/** Williams Alligator: SMMAs of the bar midpoint, shifted forward. */
export function alligator(bars: readonly Candle[], jaw = 13, jawOffset = 8, teeth = 8, teethOffset = 5, lips = 5, lipsOffset = 3) {
  const m = source(bars, 'hl2');
  return { jaw: shift(rma(m, jaw), jawOffset), teeth: shift(rma(m, teeth), teethOffset), lips: shift(rma(m, lips), lipsOffset) };
}

/** Chandelier Exit: ATR stops hung from the highest high (long) and lowest low (short). */
export function chandelier(bars: readonly Candle[], len = 22, mult = 3) {
  const a = atr(bars, len), hh = highest(pick(bars, 'high'), len), ll = lowest(pick(bars, 'low'), len);
  return { long: hh.map((h, i) => h - mult * a[i]), short: ll.map((l, i) => l + mult * a[i]) };
}

/** Chande Kroll Stop (p, x, q) from The New Technical Trader. */
export function chandeKroll(bars: readonly Candle[], p = 10, x = 1, q = 9) {
  const a = atr(bars, p);
  const fh = highest(pick(bars, 'high'), p).map((h, i) => h - x * a[i]);
  const fl = lowest(pick(bars, 'low'), p).map((l, i) => l + x * a[i]);
  return { stopShort: fullWindow(highest(fh, q), fh, q), stopLong: fullWindow(lowest(fl, q), fl, q) };
}

/** SSL Channel: SMAs of highs and lows that swap sides when the close breaks out. */
export function ssl(bars: readonly Candle[], len = 10) {
  const hi = sma(pick(bars, 'high'), len), lo = sma(pick(bars, 'low'), len);
  const up = nanArray(bars.length), down = nanArray(bars.length);
  let hlv = 0;
  for (let i = 0; i < bars.length; i++) {
    if (!isNum(hi[i]) || !isNum(lo[i])) continue;
    const c = bars[i].close;
    hlv = c > hi[i] ? 1 : c < lo[i] ? -1 : hlv;
    up[i] = hlv < 0 ? lo[i] : hi[i];
    down[i] = hlv < 0 ? hi[i] : lo[i];
  }
  return { up, down };
}

/** Random Walk Index: moves against what a random walk would cover in len bars. */
export function rwi(bars: readonly Candle[], len = 14) {
  const a = atr(bars, len), k = Math.sqrt(len);
  return {
    high: bars.map((b, i) => (i >= len && a[i] ? (b.high - bars[i - len].low) / (a[i] * k) : NaN)),
    low: bars.map((b, i) => (i >= len && a[i] ? (bars[i - len].high - b.low) / (a[i] * k) : NaN)),
  };
}

/** Elder Ray: high (bull power) and low (bear power) minus an EMA of the close. */
export function elderRay(bars: readonly Candle[], len = 13) {
  const e = ema(source(bars), len);
  return { bull: bars.map((b, i) => b.high - e[i]), bear: bars.map((b, i) => b.low - e[i]) };
}

/** Dorsey's Mass Index: sum of the single/double EMA ratio of the bar range. */
export function massIndex(bars: readonly Candle[], len = 9, sumLen = 25) {
  const e1 = ema(bars.map((b) => b.high - b.low), len), e2 = ema(e1, len);
  return sum(e1.map((v, i) => (e2[i] ? v / e2[i] : NaN)), sumLen);
}

/** Blau's Stochastic Momentum Index, −100 to 100, with an EMA signal. */
export function smi(bars: readonly Candle[], len = 10, smoothK = 3, smoothD = 3, signal = 10) {
  const hh = highest(pick(bars, 'high'), len), ll = lowest(pick(bars, 'low'), len);
  const rel = bars.map((b, i) => b.close - (hh[i] + ll[i]) / 2), rng = hh.map((h, i) => h - ll[i]);
  const a = ema(ema(rel, smoothK), smoothD), d = ema(ema(rng, smoothK), smoothD);
  const s = a.map((v, i) => (!isNum(v) ? NaN : d[i] ? (200 * v) / d[i] : 0));
  return { smi: s, signal: ema(s, signal) };
}

/** Ehlers' Relative Vigor Index: close−open vs high−low, with a symmetric-weighted signal. */
export function rvgi(bars: readonly Candle[], len = 10) {
  const sn = sum(swma(bars.map((b) => b.close - b.open)), len), sd = sum(swma(bars.map((b) => b.high - b.low)), len);
  const r = sn.map((v, i) => (!isNum(v) ? NaN : sd[i] ? v / sd[i] : 0));
  return { rvgi: r, signal: swma(r) };
}

/** Chande's Intraday Momentum Index: RSI built from open-to-close moves, 0–100. */
export function imi(bars: readonly Candle[], len = 14) {
  const g = sum(bars.map((b) => Math.max(b.close - b.open, 0)), len), l = sum(bars.map((b) => Math.max(b.open - b.close, 0)), len);
  return g.map((v, i) => (!isNum(v) ? NaN : v + l[i] ? (100 * v) / (v + l[i]) : 50));
}

/** Qstick: moving average of close − open. */
export const qstick = (bars: readonly Candle[], len = 8) => sma(bars.map((b) => b.close - b.open), len);

/**
 * Squeeze momentum: Bollinger Bands inside Keltner Channels, plus a linear-regression momentum value.
 * state: 1 = squeeze on (BB inside KC), −1 = released, 0 = neither.
 */
export function squeeze(bars: readonly Candle[], len = 20, mult = 2, kcLen = 20, kcMult = 1.5) {
  const c = source(bars), basis = sma(c, len), dev = stdev(c, len);
  const ma = sma(c, kcLen), rng = sma(tr(bars), kcLen);
  const hh = highest(pick(bars, 'high'), kcLen), ll = lowest(pick(bars, 'low'), kcLen);
  const value = linreg(c.map((v, i) => v - ((hh[i] + ll[i]) / 2 + ma[i]) / 2), kcLen);
  const state = bars.map((_, i) => {
    if (!isNum(basis[i]) || !isNum(ma[i]) || !isNum(rng[i])) return NaN;
    const ub = basis[i] + mult * dev[i], lb = basis[i] - mult * dev[i];
    const uk = ma[i] + kcMult * rng[i], lk = ma[i] - kcMult * rng[i];
    return lb > lk && ub < uk ? 1 : lb < lk && ub > uk ? -1 : 0;
  });
  return { value, state };
}

/** Klinger Volume Oscillator (StockCharts' volume force), with an EMA signal. */
export function klinger(bars: readonly Candle[], fast = 34, slow = 55, signal = 13) {
  const vf = nanArray(bars.length);
  let trend = 0, cm = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    const t = b.high + b.low + b.close > p.high + p.low + p.close ? 1 : -1;
    const dm = b.high - b.low;
    cm = t === trend ? cm + dm : p.high - p.low + dm;
    trend = t;
    vf[i] = cm ? (isNum(b.volume) ? b.volume : 0) * Math.abs(2 * (dm / cm - 1)) * t * 100 : 0;
  }
  const s = ema(vf, slow), k = ema(vf, fast).map((v, i) => v - s[i]);
  return { kvo: k, signal: ema(k, signal) };
}

/** Arms' Ease of Movement: midpoint move × range ÷ volume, averaged. Zero-volume bars count as 0. */
export function eom(bars: readonly Candle[], len = 14, divisor = 10000) {
  return sma(bars.map((b, i) => {
    if (i === 0) return NaN;
    const p = bars[i - 1];
    return b.volume > 0 ? (divisor * ((b.high + b.low) / 2 - (p.high + p.low) / 2) * (b.high - b.low)) / b.volume : 0;
  }), len);
}

/** Starts at 1000 and adds the percent change only on bars where volume moved the given way. */
function volumeIndex(bars: readonly Candle[], when: (a: number, b: number) => boolean) {
  let v = 1000;
  return bars.map((b, i) => {
    const p = bars[i - 1];
    if (p && p.close && when(b.volume, p.volume)) v += ((b.close - p.close) / p.close) * v;
    return v;
  });
}
export const nvi = (bars: readonly Candle[]) => volumeIndex(bars, (v, pv) => v < pv);
export const pvi = (bars: readonly Candle[]) => volumeIndex(bars, (v, pv) => v > pv);

/** Volume-weighted MACD (Dormeier): VWMA fast − VWMA slow, EMA signal. */
export function vwmacd(bars: readonly Candle[], fast = 12, slow = 26, signal = 9) {
  const c = source(bars), v = pick(bars, 'volume'), s = vwma(c, v, slow);
  const m = vwma(c, v, fast).map((x, i) => x - s[i]);
  const sig = ema(m, signal);
  return { macd: m, signal: sig, hist: m.map((x, i) => x - sig[i]) };
}

/** ATR as a percent of the close. */
export const atrp = (bars: readonly Candle[], len = 14) => atr(bars, len).map((a, i) => (bars[i].close ? (100 * a) / bars[i].close : NaN));

/** Chaikin Volatility: rate of change of an EMA of the bar range. */
export const chaikinVolatility = (bars: readonly Candle[], len = 10, rocLen = 10) => roc(ema(bars.map((b) => b.high - b.low), len), rocLen);

/** Stoller's STARC bands: SMA ± mult × ATR. */
export function starc(bars: readonly Candle[], len = 6, atrLen = 15, mult = 2) {
  const basis = sma(source(bars), len), a = atr(bars, atrLen);
  return { basis, upper: basis.map((v, i) => v + mult * a[i]), lower: basis.map((v, i) => v - mult * a[i]) };
}

/** Daily VWAP with volume-weighted standard deviation (bands at ± mult × dev). */
export function vwapBands(bars: readonly Candle[], mult = 1) {
  const n = bars.length, vw = nanArray(n), dev = nanArray(n);
  let day: number | null = null, pv = 0, pv2 = 0, vol = 0, base = 0;
  bars.forEach((b, i) => {
    const d = Math.floor(b.time / DAY);
    const tp = (b.high + b.low + b.close) / 3;
    if (d !== day) { day = d; pv = 0; pv2 = 0; vol = 0; base = tp; }
    const w = b.volume > 0 ? b.volume : 0, x = tp - base; // offset by the session's first price for precision
    pv += x * w; pv2 += x * x * w; vol += w;
    if (vol > 0) { const m = pv / vol; vw[i] = base + m; dev[i] = Math.sqrt(Math.max(pv2 / vol - m * m, 0)); }
    else { vw[i] = tp; dev[i] = 0; }
  });
  return { vwap: vw, dev, upper: vw.map((v, i) => v + mult * dev[i]), lower: vw.map((v, i) => v - mult * dev[i]) };
}

export function heikinAshi(bars: readonly Candle[]) {
  const out = new Array<Candle>(bars.length);
  for (let i = 0; i < bars.length; i++) out[i] = heikinAshiAt(bars, out, i);
  return out;
}

export function heikinAshiAt(bars: readonly Candle[], ha: Candle[], i: number) {
  const b = bars[i];
  const close = (b.open + b.high + b.low + b.close) / 4;
  const open = i === 0 ? (b.open + b.close) / 2 : (ha[i - 1].open + ha[i - 1].close) / 2;
  return {
    time: b.time, volume: b.volume, open, close,
    high: Math.max(b.high, open, close),
    low: Math.min(b.low, open, close),
  };
}

/** The toolkit user scripts get as `ta` (bar-based helpers are bound to the chart's bars in the worker). */
export const TA = {
  sma, ema, wma, rma, hma, dema, tema, alma, linreg, stdev, sum, cum, highest, lowest, change, mom, roc, shift,
  rsi, macd, bb, stoch, cci, crossover, crossunder, cross, pivothigh, pivotlow, vwma,
  kama, zlema, t3, mcginley, vidya, trima, linregSlope, stderrBands, ppo, kst, stc, zscore, laguerreRsi,
  connorsRsi, streak, percentrank, rvi, er, vhf, pfe, ulcer,
  // these take the chart's bars as their first argument; the worker binds them
  bars: {
    atr, tr, mfi, obv, wpr, dmi, supertrend, vwap, psar,
    alligator, chandelier, chandeKroll, ssl, rwi, elderRay, massIndex, smi, rvgi, imi, qstick, squeeze,
    klinger, eom, nvi, pvi, vwmacd, atrp, chaikinVolatility, starc, vwapBands,
  },
};
