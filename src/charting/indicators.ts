import { nanArray, pick, SOURCES, source, sma, ema, rma, wma, sum, stdev, highest, lowest, barsSinceExtreme, change, roc, cum, shift, linreg, hma, dema, tema, vwma, alma, rsi, macd, bb, stoch, cci, tr, atr, mfi, obv, wpr, dmi, supertrend, vwap, psar, er, kama, zlema, t3, mcginley, vidya, trima, linregSlope, stderrBands, ppo, kst, stc, zscore, laguerreRsi, connorsRsi, rvi, vhf, pfe, ulcer, alligator, chandelier, chandeKroll, ssl, rwi, elderRay, massIndex, smi, rvgi, imi, qstick, squeeze, klinger, eom, nvi, pvi, vwmacd, atrp, chaikinVolatility, starc, vwapBands } from '../analysis/indicators';
const isNum = Number.isFinite;
const DAY = 86400;
export * from '../analysis/indicators';
// Ported from Wickline, MIT © 2026 Wickline contributors.
// Technical indicators.
// Every calc(bars, params, ctx) returns arrays aligned 1:1 with the bars; NaN = no value (a gap).
// The math helpers are also exported as `ta` for user scripts (see script-worker.js).

import { withAlpha, t } from './labels';
import type { Candle, IndicatorDefinition, IndicatorInstance, IndicatorParameter, ParameterValues, IndicatorFill, IndicatorPlot } from './types';



// Candle colors of the current theme (live bindings: importers see updates).
export let UP = '#089981';
export let DOWN = '#F23645';
export function setTrendColors(up: string, down: string) { UP = up; DOWN = down; }
const alpha = withAlpha;
const studyBlue = '#1976D2';
export const PALETTE = [studyBlue, '#D65A00', '#9334CB', '#00838F', '#AF7900', '#34853B', '#D62F6C', '#795548'];

export function plotColor(plot: IndicatorPlot, instance: IndicatorInstance, index: number) {
  const initial = plot.color === 'auto' ? PALETTE[index % PALETTE.length] : plot.color;
  return instance.colors?.[plot.key] ?? initial ?? studyBlue;
}

// ---------------------------------------------------------------------------
// Indicator definitions
// ---------------------------------------------------------------------------

const P = (key: string, label: string, def: number, min = 1, max = 1000, step = 1) => ({ key, label, def, min, max, step });
/** What the source options show (their values stay the ids above; hl2, hlc3 and ohlc4 show as they are). */
const SOURCE_LABELS = { close: t('ind.src.close'), open: t('ind.src.open'), high: t('ind.src.high'), low: t('ind.src.low') };
const SRC = (def = 'close'): IndicatorParameter => ({ key: 'source', label: t('ind.p.source'), def, type: 'select', options: SOURCES, optionLabels: SOURCE_LABELS });
const levelsFill = (top: number, bottom: number, color: string): IndicatorFill => ({ from: '_top', to: '_bottom', color, consts: { _top: top, _bottom: bottom } });
/** MACD-style histogram colours: strong while moving away from zero, pale while moving back. */
const macdHistColor = (hist: number[], i: number) => {
  const h = hist[i], prev = hist[i - 1];
  if (h >= 0) return isNum(prev) && h < prev ? '#B2DFDB' : '#26A69A';
  return isNum(prev) && h > prev ? '#FFCDD2' : '#FF5252';
};

/** Builds a simple single-line moving average definition. */
const maDef = (name: string, short: string, description: string, len: number, fn: (src: number[], length: number, bars: readonly Candle[]) => number[]): IndicatorDefinition => ({
  name, short, description, category: 'Moving averages', overlay: true,
  params: [P('length', t('ind.p.length'), len), SRC()],
  plots: [{ key: 'ma', title: short, color: 'auto' }],
  calc: (bars, p) => ({ ma: fn(source(bars, p.source), p.length, bars) }),
});

export const CATEGORIES = [
  'Moving averages', 'Bands & channels', 'Trend', 'Oscillators', 'Momentum', 'Trend strength', 'Volume', 'Volatility',
];

const CATEGORY_KEYS: Record<string, string> = {
  'Moving averages': 'ind.cat.ma', 'Bands & channels': 'ind.cat.bands', Trend: 'ind.cat.trend', Oscillators: 'ind.cat.osc',
  Momentum: 'ind.cat.momentum', 'Trend strength': 'ind.cat.strength', Volume: 'ind.cat.volume', Volatility: 'ind.cat.volatility',
};
/** A category (an English id, as in CATEGORIES and def.category) in the UI language. */
export const categoryLabel = (c: string) => (CATEGORY_KEYS[c] ? t(CATEGORY_KEYS[c]) : c);
/** The text shown for option o of a select param p; the option's value stays o. */
export const optionLabel = (p: IndicatorParameter, o: string | number) => (p.optionLabels && Object.hasOwn(p.optionLabels, o) ? p.optionLabels[o] : String(o));

export const INDICATORS: Record<string, IndicatorDefinition> = {
  // --- Moving averages ------------------------------------------------------
  sma: maDef(t('ind.sma.name'), 'SMA', t('ind.sma.desc'), 20, sma),
  ema: maDef(t('ind.ema.name'), 'EMA', t('ind.ema.desc'), 21, (s, len) => ema(s, len)),
  wma: maDef(t('ind.wma.name'), 'WMA', t('ind.wma.desc'), 9, wma),
  hma: maDef(t('ind.hma.name'), 'HMA', t('ind.hma.desc'), 9, hma),
  dema: maDef(t('ind.dema.name'), 'DEMA', t('ind.dema.desc'), 9, dema),
  tema: maDef(t('ind.tema.name'), 'TEMA', t('ind.tema.desc'), 9, tema),
  smma: maDef(t('ind.smma.name'), 'SMMA', t('ind.smma.desc'), 7, rma),
  vwma: maDef(t('ind.vwma.name'), 'VWMA', t('ind.vwma.desc'), 20, (s, len, bars) => vwma(s, pick(bars, 'volume'), len)),
  alma: maDef(t('ind.alma.name'), 'ALMA', t('ind.alma.desc'), 9, (s, len) => alma(s, len)),
  lsma: maDef(t('ind.lsma.name'), 'LSMA', t('ind.lsma.desc'), 25, (s, len) => linreg(s, len)),
  macross: {
    name: t('ind.macross.name'), short: 'MA Cross', description: t('ind.macross.desc'), category: 'Moving averages', overlay: true,
    params: [P('fast', t('ind.p.fastLength'), 9), P('slow', t('ind.p.slowLength'), 21), { key: 'kind', label: t('ind.p.type'), def: 'EMA', type: 'select', options: ['EMA', 'SMA'] }],
    plots: [{ key: 'fast', title: t('ind.plot.fast'), color: '#008C9C' }, { key: 'slow', title: t('ind.plot.slow'), color: '#D76A00' }],
    calc: (bars, p) => {
      const c = source(bars), f = p.kind === 'SMA' ? sma : ema;
      return { fast: f(c, p.fast), slow: f(c, p.slow) };
    },
  },
  kama: {
    name: t('ind.kama.name'), short: 'KAMA', description: t('ind.kama.desc'), category: 'Moving averages', overlay: true,
    params: [P('length', t('ind.p.lengthOf', { name: 'ER' }), 10), P('fast', t('ind.p.fastLength'), 2), P('slow', t('ind.p.slowLength'), 30), SRC()],
    plots: [{ key: 'ma', title: 'KAMA', color: 'auto' }],
    calc: (bars, p) => ({ ma: kama(source(bars, p.source), p.length, p.fast, p.slow) }),
  },
  zlema: maDef(t('ind.zlema.name'), 'ZLEMA', t('ind.zlema.desc'), 20, zlema),
  t3: {
    name: t('ind.t3.name'), short: 'T3', description: t('ind.t3.desc'), category: 'Moving averages', overlay: true,
    params: [P('length', t('ind.p.length'), 5), P('vfactor', t('ind.p.vfactor'), 0.7, 0, 1, 0.05), SRC()],
    plots: [{ key: 'ma', title: 'T3', color: 'auto' }],
    calc: (bars, p) => ({ ma: t3(source(bars, p.source), p.length, p.vfactor) }),
  },
  mcginley: maDef(t('ind.mcginley.name'), 'McGinley', t('ind.mcginley.desc'), 14, mcginley),
  vidya: {
    name: t('ind.vidya.name'), short: 'VIDYA', description: t('ind.vidya.desc'), category: 'Moving averages', overlay: true,
    params: [P('length', t('ind.p.length'), 9), P('cmoLength', t('ind.p.lengthOf', { name: 'CMO' }), 9), SRC()],
    plots: [{ key: 'ma', title: 'VIDYA', color: 'auto' }],
    calc: (bars, p) => ({ ma: vidya(source(bars, p.source), p.length, p.cmoLength) }),
  },
  trima: maDef(t('ind.trima.name'), 'TRIMA', t('ind.trima.desc'), 20, trima),
  maribbon: {
    name: t('ind.maribbon.name'), short: 'MA Ribbon', description: t('ind.maribbon.desc'), category: 'Moving averages', overlay: true,
    params: [
      { key: 'kind', label: t('ind.p.type'), def: 'EMA', type: 'select', options: ['EMA', 'SMA'] },
      P('len1', t('ind.p.lengthOf', { name: 'MA #1' }), 20), P('len2', t('ind.p.lengthOf', { name: 'MA #2' }), 50),
      P('len3', t('ind.p.lengthOf', { name: 'MA #3' }), 100), P('len4', t('ind.p.lengthOf', { name: 'MA #4' }), 200), SRC(),
    ],
    plots: [
      { key: 'ma1', title: 'MA #1', color: '#AD8A00', width: 1 },
      { key: 'ma2', title: 'MA #2', color: '#DF7900', width: 1 },
      { key: 'ma3', title: 'MA #3', color: '#ED5000', width: 1 },
      { key: 'ma4', title: 'MA #4', color: '#F60C0C', width: 1 },
    ],
    calc: (bars, p) => {
      const c = source(bars, p.source), f = p.kind === 'SMA' ? sma : ema;
      return { ma1: f(c, p.len1), ma2: f(c, p.len2), ma3: f(c, p.len3), ma4: f(c, p.len4) };
    },
  },
  gmma: {
    name: t('ind.gmma.name'), short: 'GMMA', description: t('ind.gmma.desc'), category: 'Moving averages', overlay: true,
    params: [SRC()],
    plots: [3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60].map((len) => (
      { key: `e${len}`, title: `EMA ${len}`, color: len < 30 ? '#26A69A' : '#EF5350', width: 1 })),
    calc: (bars, p) => {
      const c = source(bars, p.source);
      return Object.fromEntries([3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60].map((len) => [`e${len}`, ema(c, len)]));
    },
  },

  // --- Bands & channels -------------------------------------------------------
  bb: {
    name: t('ind.bb.name'), short: 'BB', description: t('ind.bb.desc'), category: 'Bands & channels', overlay: true,
    params: [P('length', t('ind.p.length'), 20), P('mult', t('ind.p.stdDev'), 2, 0.1, 10, 0.1), SRC()],
    plots: [
      { key: 'upper', title: t('ind.plot.upper'), color: studyBlue, width: 1 },
      { key: 'basis', title: t('ind.plot.basis'), color: '#FF6D00', width: 1 },
      { key: 'lower', title: t('ind.plot.lower'), color: studyBlue, width: 1 },
    ],
    fills: [{ from: 'upper', to: 'lower', color: 'rgba(33, 150, 243, 0.07)' }],
    calc: (bars, p) => bb(source(bars, p.source), p.length, p.mult),
  },
  keltner: {
    name: t('ind.keltner.name'), short: 'KC', description: t('ind.keltner.desc'), category: 'Bands & channels', overlay: true,
    params: [P('length', t('ind.p.length'), 20), P('mult', t('ind.p.mult'), 2, 0.1, 10, 0.1), P('atrLength', t('ind.p.lengthOf', { name: 'ATR' }), 10)],
    plots: [
      { key: 'upper', title: t('ind.plot.upper'), color: studyBlue, width: 1 },
      { key: 'basis', title: t('ind.plot.basis'), color: studyBlue, width: 1 },
      { key: 'lower', title: t('ind.plot.lower'), color: studyBlue, width: 1 },
    ],
    fills: [{ from: 'upper', to: 'lower', color: 'rgba(33, 150, 243, 0.07)' }],
    calc: (bars, p) => {
      const basis = ema(source(bars), p.length), a = atr(bars, p.atrLength);
      return { basis, upper: basis.map((v, i) => v + p.mult * a[i]), lower: basis.map((v, i) => v - p.mult * a[i]) };
    },
  },
  donchian: {
    name: t('ind.donchian.name'), short: 'DC', description: t('ind.donchian.desc'), category: 'Bands & channels', overlay: true,
    params: [P('length', t('ind.p.length'), 20)],
    plots: [
      { key: 'upper', title: t('ind.plot.upper'), color: studyBlue, width: 1 },
      { key: 'basis', title: t('ind.plot.basis'), color: '#FF6D00', width: 1 },
      { key: 'lower', title: t('ind.plot.lower'), color: studyBlue, width: 1 },
    ],
    fills: [{ from: 'upper', to: 'lower', color: 'rgba(33, 150, 243, 0.07)' }],
    calc: (bars, p) => {
      const upper = highest(pick(bars, 'high'), p.length), lower = lowest(pick(bars, 'low'), p.length);
      return { upper, lower, basis: upper.map((v, i) => (v + lower[i]) / 2) };
    },
  },
  envelopes: {
    name: t('ind.envelopes.name'), short: 'Env', description: t('ind.envelopes.desc'), category: 'Bands & channels', overlay: true,
    params: [P('length', t('ind.p.length'), 20), P('percent', t('ind.p.percent'), 10, 0.1, 100, 0.1)],
    plots: [
      { key: 'upper', title: t('ind.plot.upper'), color: studyBlue, width: 1 },
      { key: 'basis', title: t('ind.plot.basis'), color: '#FF6D00', width: 1 },
      { key: 'lower', title: t('ind.plot.lower'), color: studyBlue, width: 1 },
    ],
    fills: [{ from: 'upper', to: 'lower', color: 'rgba(33, 150, 243, 0.07)' }],
    calc: (bars, p) => {
      const basis = sma(source(bars), p.length), k = p.percent / 100;
      return { basis, upper: basis.map((v) => v * (1 + k)), lower: basis.map((v) => v * (1 - k)) };
    },
  },
  starc: {
    name: t('ind.starc.name'), short: 'STARC', description: t('ind.starc.desc'), category: 'Bands & channels', overlay: true,
    params: [P('length', t('ind.p.lengthOf', { name: 'SMA' }), 6), P('atrLength', t('ind.p.lengthOf', { name: 'ATR' }), 15), P('mult', t('ind.p.mult'), 2, 0.1, 10, 0.1)],
    plots: [
      { key: 'upper', title: t('ind.plot.upper'), color: studyBlue, width: 1 },
      { key: 'basis', title: t('ind.plot.basis'), color: '#FF6D00', width: 1 },
      { key: 'lower', title: t('ind.plot.lower'), color: studyBlue, width: 1 },
    ],
    fills: [{ from: 'upper', to: 'lower', color: 'rgba(33, 150, 243, 0.07)' }],
    calc: (bars, p) => starc(bars, p.length, p.atrLength, p.mult),
  },
  sebands: {
    name: t('ind.sebands.name'), short: 'SE Bands', description: t('ind.sebands.desc'), category: 'Bands & channels', overlay: true,
    params: [P('length', t('ind.p.length'), 21, 3), P('mult', t('ind.p.stdErrors'), 2, 0.1, 10, 0.1), P('smooth', t('ind.p.smoothing'), 3), SRC()], // a standard error needs 3 points
    plots: [
      { key: 'upper', title: t('ind.plot.upper'), color: studyBlue, width: 1 },
      { key: 'basis', title: t('ind.plot.basis'), color: '#FF6D00', width: 1 },
      { key: 'lower', title: t('ind.plot.lower'), color: studyBlue, width: 1 },
    ],
    fills: [{ from: 'upper', to: 'lower', color: 'rgba(33, 150, 243, 0.07)' }],
    calc: (bars, p) => stderrBands(source(bars, p.source), p.length, p.mult, p.smooth),
  },
  vwapbands: {
    name: t('ind.vwapbands.name'), short: 'VWAP Bands', description: t('ind.vwapbands.desc'), category: 'Bands & channels', overlay: true,
    params: [P('mult1', t('ind.p.bandMult', { n: 1 }), 1, 0.1, 10, 0.1), P('mult2', t('ind.p.bandMult', { n: 2 }), 2, 0.1, 10, 0.1)],
    plots: [
      { key: 'upper2', title: t('ind.plot.upperN', { n: 2 }), color: '#43A047', width: 1 },
      { key: 'upper1', title: t('ind.plot.upperN', { n: 1 }), color: studyBlue, width: 1 },
      { key: 'vwap', title: 'VWAP', color: '#E040FB' },
      { key: 'lower1', title: t('ind.plot.lowerN', { n: 1 }), color: studyBlue, width: 1 },
      { key: 'lower2', title: t('ind.plot.lowerN', { n: 2 }), color: '#43A047', width: 1 },
    ],
    fills: [{ from: 'upper1', to: 'lower1', color: 'rgba(33, 150, 243, 0.07)' }],
    calc: (bars, p) => {
      const { vwap: v, dev } = vwapBands(bars);
      const band = (k: number) => v.map((x, i) => x + k * dev[i]);
      return { vwap: v, upper1: band(p.mult1), lower1: band(-p.mult1), upper2: band(p.mult2), lower2: band(-p.mult2) };
    },
  },

  // --- Trend ----------------------------------------------------------------------
  supertrend: {
    name: t('ind.supertrend.name'), short: 'Supertrend', description: t('ind.supertrend.desc'), category: 'Trend', overlay: true,
    params: [P('length', t('ind.p.lengthOf', { name: 'ATR' }), 10), P('factor', t('ind.p.factor'), 3, 0.1, 20, 0.1)],
    plots: [
      { key: 'up', title: t('ind.plot.upTrend'), color: UP, optional: true },
      { key: 'down', title: t('ind.plot.downTrend'), color: DOWN, optional: true },
    ],
    calc: (bars, p) => {
      const { value, direction } = supertrend(bars, p.factor, p.length);
      return {
        up: value.map((v, i) => (direction[i] === 1 ? v : NaN)),
        down: value.map((v, i) => (direction[i] === -1 ? v : NaN)),
      };
    },
  },
  ichimoku: {
    name: t('ind.ichimoku.name'), short: 'Ichimoku', description: t('ind.ichimoku.desc'), category: 'Trend', overlay: true, hideLastValue: true,
    params: [P('conversion', t('ind.p.conversionLength'), 9), P('base', t('ind.p.baseLength'), 26), P('spanB', t('ind.p.spanBLength'), 52), P('displacement', t('ind.p.displacement'), 26)],
    plots: [
      { key: 'conversion', title: t('ind.plot.conversion'), color: studyBlue, width: 1 },
      { key: 'base', title: t('ind.plot.base'), color: '#B71C1C', width: 1 },
      { key: 'lagging', title: t('ind.plot.lagging'), color: '#43A047', width: 1 },
      { key: 'spanA', title: t('ind.plot.leadingA'), color: '#54A66C', width: 1 },
      { key: 'spanB', title: t('ind.plot.leadingB'), color: '#E86A75', width: 1 },
    ],
    fills: [{ from: 'spanA', to: 'spanB', colors: ['rgba(67, 160, 71, 0.12)', 'rgba(244, 67, 54, 0.12)'] }],
    calc: (bars, p) => {
      const h = pick(bars, 'high'), l = pick(bars, 'low');
      const mid = (len: number) => { const hh = highest(h, len), ll = lowest(l, len); return hh.map((v, i) => (v + ll[i]) / 2); };
      const conversion = mid(p.conversion), base = mid(p.base), b52 = mid(p.spanB);
      const d = p.displacement - 1;
      const a = conversion.map((v, i) => (v + base[i]) / 2);
      return {
        conversion, base,
        lagging: bars.map((_, i) => (i + d < bars.length ? bars[i + d].close : NaN)),
        spanA: shift(a, d), spanB: shift(b52, d),
      };
    },
  },
  psar: {
    name: t('ind.psar.name'), short: 'SAR', description: t('ind.psar.desc'), category: 'Trend', overlay: true,
    params: [P('start', t('ind.p.start'), 0.02, 0.001, 1, 0.001), P('inc', t('ind.p.increment'), 0.02, 0.001, 1, 0.001), P('max', t('ind.p.maximum'), 0.2, 0.01, 1, 0.01)],
    plots: [{ key: 'sar', title: 'SAR', type: 'dots', colorFn: (i, out) => (out.dir[i] === 1 ? UP : DOWN) }],
    calc: (bars, p) => psar(bars, p.start, p.inc, p.max),
  },
  vwap: {
    name: t('ind.vwap.name'), short: 'VWAP', description: t('ind.vwap.desc'), category: 'Trend', overlay: true,
    params: [],
    plots: [{ key: 'vwap', title: 'VWAP', color: studyBlue }],
    calc: (bars) => ({ vwap: vwap(bars) }),
  },
  pivots: {
    name: t('ind.pivots.name'), short: 'Pivots', description: t('ind.pivots.desc'), category: 'Trend', overlay: true, hideLastValue: true,
    params: [{
      key: 'kind', label: t('ind.p.type'), def: 'Traditional', type: 'select', options: ['Traditional', 'Fibonacci'],
      optionLabels: { Traditional: t('ind.opt.traditional'), Fibonacci: t('ind.opt.fibonacci') },
    }],
    plots: [
      { key: 'r3', title: 'R3', color: '#EC5246', width: 1, type: 'step' },
      { key: 'r2', title: 'R2', color: '#EC5246', width: 1, type: 'step' },
      { key: 'r1', title: 'R1', color: '#EC5246', width: 1, type: 'step' },
      { key: 'p', title: 'P', color: '#D76A00', width: 1, type: 'step' },
      { key: 's1', title: 'S1', color: '#34B886', width: 1, type: 'step' },
      { key: 's2', title: 'S2', color: '#34B886', width: 1, type: 'step' },
      { key: 's3', title: 'S3', color: '#34B886', width: 1, type: 'step' },
    ],
    calc: (bars, p, ctx = {}) => {
      // Period: day for intraday charts, week for daily, month for weekly, year for monthly.
      const sec = ctx.tfSec || 3600;
      const periodOf = (t: number) => {
        if (sec < DAY) return Math.floor(t / DAY);
        const d = new Date(t * 1000);
        if (sec < 7 * DAY) return Math.floor((t / DAY + 3) / 7);
        if (sec < 28 * DAY) return d.getUTCFullYear() * 12 + d.getUTCMonth();
        return d.getUTCFullYear();
      };
      const keys = ['p', 'r1', 's1', 'r2', 's2', 'r3', 's3'];
      const out = Object.fromEntries(keys.map((k) => [k, nanArray(bars.length)]));
      let cur: number | null = null, lv: Record<string, number> | null = null;
      let ph = -Infinity, pl = Infinity, pc = NaN, curH = -Infinity, curL = Infinity;
      bars.forEach((b, i) => {
        const per = periodOf(b.time);
        if (per !== cur) {
          if (cur !== null) { ph = curH; pl = curL; pc = bars[i - 1].close; }
          cur = per; curH = -Infinity; curL = Infinity;
          if (isNum(pc)) {
            const pp = (ph + pl + pc) / 3, r = ph - pl;
            lv = p.kind === 'Fibonacci'
              ? { p: pp, r1: pp + 0.382 * r, s1: pp - 0.382 * r, r2: pp + 0.618 * r, s2: pp - 0.618 * r, r3: pp + r, s3: pp - r }
              : { p: pp, r1: 2 * pp - pl, s1: 2 * pp - ph, r2: pp + r, s2: pp - r, r3: ph + 2 * (pp - pl), s3: pl - 2 * (ph - pp) };
          }
          curH = b.high; curL = b.low;
          return; // leave a gap at the first bar of each period
        }
        curH = Math.max(curH, b.high); curL = Math.min(curL, b.low);
        if (lv) for (const k of keys) out[k][i] = lv[k];
      });
      return out;
    },
  },
  alligator: {
    name: t('ind.alligator.name'), short: 'Alligator', description: t('ind.alligator.desc'), category: 'Trend', overlay: true,
    params: [
      P('jaw', t('ind.p.jawLength'), 13), P('jawOffset', t('ind.p.jawOffset'), 8, 0, 100), P('teeth', t('ind.p.teethLength'), 8),
      P('teethOffset', t('ind.p.teethOffset'), 5, 0, 100), P('lips', t('ind.p.lipsLength'), 5), P('lipsOffset', t('ind.p.lipsOffset'), 3, 0, 100),
    ],
    plots: [
      { key: 'jaw', title: t('ind.plot.jaw'), color: '#2962FF' },
      { key: 'teeth', title: t('ind.plot.teeth'), color: '#E91E63' },
      { key: 'lips', title: t('ind.plot.lips'), color: '#66BB6A' },
    ],
    calc: (bars, p) => alligator(bars, p.jaw, p.jawOffset, p.teeth, p.teethOffset, p.lips, p.lipsOffset),
  },
  chandelier: {
    name: t('ind.chandelier.name'), short: 'Chandelier', description: t('ind.chandelier.desc'), category: 'Trend', overlay: true,
    params: [P('length', t('ind.p.length'), 22), P('mult', t('ind.p.multOf', { name: 'ATR' }), 3, 0.1, 20, 0.1)],
    plots: [{ key: 'long', title: t('ind.plot.longStop'), color: '#26A69A', width: 1 }, { key: 'short', title: t('ind.plot.shortStop'), color: '#EF5350', width: 1 }],
    calc: (bars, p) => chandelier(bars, p.length, p.mult),
  },
  ckstop: {
    name: t('ind.ckstop.name'), short: 'CK Stop', description: t('ind.ckstop.desc'), category: 'Trend', overlay: true,
    params: [P('p', t('ind.p.lengthOf', { name: 'ATR' }), 10), P('x', t('ind.p.multOf', { name: 'ATR' }), 1, 0.1, 20, 0.1), P('q', t('ind.p.stopLength'), 9)],
    plots: [{ key: 'stopLong', title: t('ind.plot.longStop'), color: '#2962FF', width: 1 }, { key: 'stopShort', title: t('ind.plot.shortStop'), color: '#FF6D00', width: 1 }],
    calc: (bars, p) => chandeKroll(bars, p.p, p.x, p.q),
  },
  ssl: {
    name: t('ind.ssl.name'), short: 'SSL', description: t('ind.ssl.desc'), category: 'Trend', overlay: true,
    params: [P('length', t('ind.p.length'), 10)],
    plots: [{ key: 'up', title: t('ind.plot.up'), color: '#26A69A' }, { key: 'down', title: t('ind.plot.down'), color: '#EF5350' }],
    fills: [{ from: 'up', to: 'down', colors: ['rgba(38, 166, 154, 0.1)', 'rgba(239, 83, 80, 0.1)'] }],
    calc: (bars, p) => ssl(bars, p.length),
  },

  // --- Oscillators ------------------------------------------------------------------
  rsi: {
    name: t('ind.rsi.name'), short: 'RSI', description: t('ind.rsi.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14), SRC()],
    levels: [70, 30],
    fills: [levelsFill(70, 30, 'rgba(126, 87, 194, 0.08)')],
    plots: [{ key: 'rsi', title: 'RSI', color: '#7E57C2' }],
    calc: (bars, p) => ({ rsi: rsi(source(bars, p.source), p.length) }),
  },
  stochrsi: {
    name: t('ind.stochrsi.name'), short: 'Stoch RSI', description: t('ind.stochrsi.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('k', 'K', 3), P('d', 'D', 3), P('rsiLength', t('ind.p.lengthOf', { name: 'RSI' }), 14), P('stochLength', t('ind.p.stochLength'), 14)],
    levels: [80, 20],
    fills: [levelsFill(80, 20, 'rgba(33, 150, 243, 0.07)')],
    plots: [{ key: 'k', title: 'K', color: studyBlue }, { key: 'd', title: 'D', color: '#FF6D00' }],
    calc: (bars, p) => {
      const r = rsi(source(bars), p.rsiLength);
      const k = sma(stoch(r, r, r, p.stochLength), p.k);
      return { k, d: sma(k, p.d) };
    },
  },
  stoch: {
    name: t('ind.stoch.name'), short: 'Stoch', description: t('ind.stoch.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.lengthOf', { name: '%K' }), 14), P('smooth', t('ind.p.smoothingOf', { name: '%K' }), 3), P('d', t('ind.p.smoothingOf', { name: '%D' }), 3)],
    levels: [80, 20],
    fills: [levelsFill(80, 20, 'rgba(33, 150, 243, 0.07)')],
    plots: [{ key: 'k', title: '%K', color: studyBlue }, { key: 'd', title: '%D', color: '#FF6D00' }],
    calc: (bars, p) => {
      const k = sma(stoch(source(bars), pick(bars, 'high'), pick(bars, 'low'), p.length), p.smooth);
      return { k, d: sma(k, p.d) };
    },
  },
  cci: {
    name: t('ind.cci.name'), short: 'CCI', description: t('ind.cci.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 20), SRC('hlc3')],
    levels: [100, -100],
    fills: [levelsFill(100, -100, 'rgba(33, 150, 243, 0.07)')],
    plots: [{ key: 'cci', title: 'CCI', color: studyBlue }],
    calc: (bars, p) => ({ cci: cci(source(bars, p.source), p.length) }),
  },
  willr: {
    name: t('ind.willr.name'), short: '%R', description: t('ind.willr.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14)],
    levels: [-20, -80],
    fills: [levelsFill(-20, -80, 'rgba(126, 87, 194, 0.08)')],
    plots: [{ key: 'r', title: '%R', color: '#7E57C2' }],
    calc: (bars, p) => ({ r: wpr(bars, p.length) }),
  },
  mfi: {
    name: t('ind.mfi.name'), short: 'MFI', description: t('ind.mfi.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14)],
    levels: [80, 20],
    fills: [levelsFill(80, 20, 'rgba(126, 87, 194, 0.08)')],
    plots: [{ key: 'mfi', title: 'MF', color: '#7E57C2' }],
    calc: (bars, p) => ({ mfi: mfi(bars, p.length) }),
  },
  uo: {
    name: t('ind.uo.name'), short: 'UO', description: t('ind.uo.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('fast', t('ind.p.fast'), 7), P('middle', t('ind.p.middle'), 14), P('slow', t('ind.p.slow'), 28)],
    plots: [{ key: 'uo', title: 'UO', color: '#F44336' }],
    calc: (bars, p) => {
      const bp = bars.map((b, i) => b.close - Math.min(b.low, i ? bars[i - 1].close : b.low));
      const t = bars.map((b, i) => Math.max(b.high, i ? bars[i - 1].close : b.high) - Math.min(b.low, i ? bars[i - 1].close : b.low));
      const avg = (len: number) => { const a = sum(bp, len), c = sum(t, len); return a.map((v, i) => v / c[i]); };
      const a1 = avg(p.fast), a2 = avg(p.middle), a3 = avg(p.slow);
      return { uo: a1.map((v, i) => (100 * (4 * v + 2 * a2[i] + a3[i])) / 7) };
    },
  },
  cmo: {
    name: t('ind.cmo.name'), short: 'CMO', description: t('ind.cmo.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 9)],
    levels: [50, -50],
    plots: [{ key: 'cmo', title: 'CMO', color: studyBlue }],
    calc: (bars, p) => {
      const ch = change(source(bars));
      const su = sum(ch.map((v) => (v > 0 ? v : 0)), p.length), sd = sum(ch.map((v) => (v < 0 ? -v : 0)), p.length);
      return { cmo: su.map((u, i) => (u + sd[i] ? (100 * (u - sd[i])) / (u + sd[i]) : 0)) };
    },
  },
  fisher: {
    name: t('ind.fisher.name'), short: 'Fisher', description: t('ind.fisher.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 9)],
    levels: [1.5, 0, -1.5],
    plots: [{ key: 'fisher', title: 'Fisher', color: studyBlue }, { key: 'trigger', title: t('ind.plot.trigger'), color: '#FF6D00' }],
    calc: (bars, p) => {
      const h = source(bars, 'hl2'), hh = highest(h, p.length), ll = lowest(h, p.length);
      const fisher = nanArray(bars.length), trigger = nanArray(bars.length);
      let v = 0, f = 0;
      for (let i = 0; i < bars.length; i++) {
        if (!isNum(hh[i])) continue;
        const r = hh[i] - ll[i];
        v = 0.66 * ((r ? (h[i] - ll[i]) / r : 0.5) - 0.5) + 0.67 * v;
        v = Math.max(-0.999, Math.min(0.999, v));
        trigger[i] = f;
        f = 0.5 * Math.log((1 + v) / (1 - v)) + 0.5 * f;
        fisher[i] = f;
      }
      return { fisher, trigger };
    },
  },
  tsi: {
    name: t('ind.tsi.name'), short: 'TSI', description: t('ind.tsi.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('long', t('ind.p.longLength'), 25), P('short', t('ind.p.shortLength'), 13), P('signal', t('ind.p.signalLength'), 13)],
    levels: [0],
    plots: [{ key: 'tsi', title: 'TSI', color: studyBlue }, { key: 'signal', title: t('ind.plot.signal'), color: '#EC5246' }],
    calc: (bars, p) => {
      const pc = change(source(bars));
      const ds = ema(ema(pc, p.long), p.short), dsa = ema(ema(pc.map(Math.abs), p.long), p.short);
      const t = ds.map((v, i) => (dsa[i] ? (100 * v) / dsa[i] : NaN));
      return { tsi: t, signal: ema(t, p.signal) };
    },
  },
  trix: {
    name: t('ind.trix.name'), short: 'TRIX', description: t('ind.trix.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 18)],
    levels: [0],
    plots: [{ key: 'trix', title: 'TRIX', color: '#EC5246' }],
    calc: (bars, p) => {
      const e = ema(ema(ema(source(bars).map(Math.log), p.length), p.length), p.length);
      return { trix: change(e).map((v) => v * 10000) };
    },
  },
  dpo: {
    name: t('ind.dpo.name'), short: 'DPO', description: t('ind.dpo.desc'), category: 'Oscillators', overlay: false,
    params: [P('length', t('ind.p.length'), 21)],
    levels: [0],
    plots: [{ key: 'dpo', title: 'DPO', color: '#43A047' }],
    calc: (bars, p) => {
      const c = source(bars), ma = sma(c, p.length), back = Math.floor(p.length / 2) + 1;
      return { dpo: c.map((v, i) => (i >= back ? v - ma[i - back] : NaN)) };
    },
  },
  coppock: {
    name: t('ind.coppock.name'), short: 'Coppock', description: t('ind.coppock.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('wma', t('ind.p.lengthOf', { name: 'WMA' }), 10), P('longRoc', t('ind.p.longRoc'), 14), P('shortRoc', t('ind.p.shortRoc'), 11)],
    levels: [0],
    plots: [{ key: 'c', title: 'Coppock', color: studyBlue }],
    calc: (bars, p) => {
      const c = source(bars), a = roc(c, p.longRoc), b = roc(c, p.shortRoc);
      return { c: wma(a.map((v, i) => v + b[i]), p.wma) };
    },
  },
  bbpct: {
    name: t('ind.bbpct.name'), short: '%B', description: t('ind.bbpct.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 20), P('mult', t('ind.p.stdDev'), 2, 0.1, 10, 0.1)],
    levels: [1, 0],
    fills: [levelsFill(1, 0, 'rgba(38, 166, 154, 0.08)')],
    plots: [{ key: 'b', title: '%B', color: '#26A69A' }],
    calc: (bars, p) => {
      const c = source(bars), { upper, lower } = bb(c, p.length, p.mult);
      return { b: c.map((v, i) => (v - lower[i]) / (upper[i] - lower[i])) };
    },
  },
  stc: {
    name: t('ind.stc.name'), short: 'STC', description: t('ind.stc.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [
      P('length', t('ind.p.cycleLength'), 10, 2), P('fast', t('ind.p.fastLength'), 23), P('slow', t('ind.p.slowLength'), 50),
      P('factor', t('ind.p.factor'), 0.5, 0.01, 1, 0.01), SRC(),
    ],
    levels: [75, 25],
    fills: [levelsFill(75, 25, 'rgba(33, 150, 243, 0.07)')],
    plots: [{ key: 'stc', title: 'STC', color: '#26A69A' }],
    calc: (bars, p) => ({ stc: stc(source(bars, p.source), p.length, p.fast, p.slow, p.factor) }),
  },
  rvgi: {
    name: t('ind.rvgi.name'), short: 'RVGI', description: t('ind.rvgi.desc'), category: 'Oscillators', overlay: false, precision: 3,
    params: [P('length', t('ind.p.length'), 10)],
    levels: [0],
    plots: [{ key: 'rvgi', title: 'RVGI', color: '#26A69A' }, { key: 'signal', title: t('ind.plot.signal'), color: '#EF5350' }],
    calc: (bars, p) => rvgi(bars, p.length),
  },
  smi: {
    name: t('ind.smi.name'), short: 'SMI', description: t('ind.smi.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [
      P('length', t('ind.p.lengthOf', { name: '%K' }), 10), P('smoothK', t('ind.p.firstSmoothing'), 3),
      P('smoothD', t('ind.p.secondSmoothing'), 3), P('signal', t('ind.p.signalLength'), 10),
    ],
    levels: [40, -40],
    fills: [levelsFill(40, -40, 'rgba(33, 150, 243, 0.07)')],
    plots: [{ key: 'smi', title: 'SMI', color: studyBlue }, { key: 'signal', title: t('ind.plot.signal'), color: '#FF6D00' }],
    calc: (bars, p) => smi(bars, p.length, p.smoothK, p.smoothD, p.signal),
  },
  crsi: {
    name: t('ind.crsi.name'), short: 'CRSI', description: t('ind.crsi.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('rsiLength', t('ind.p.lengthOf', { name: 'RSI' }), 3), P('streakLength', t('ind.p.streakLength'), 2), P('rankLength', t('ind.p.rankLength'), 100), SRC()],
    levels: [90, 10],
    fills: [levelsFill(90, 10, 'rgba(126, 87, 194, 0.08)')],
    plots: [{ key: 'crsi', title: 'CRSI', color: '#7E57C2' }],
    calc: (bars, p) => ({ crsi: connorsRsi(source(bars, p.source), p.rsiLength, p.streakLength, p.rankLength) }),
  },
  laguerre: {
    name: t('ind.laguerre.name'), short: 'Laguerre RSI', description: t('ind.laguerre.desc'), category: 'Oscillators', overlay: false, precision: 3,
    params: [P('gamma', t('ind.p.gamma'), 0.5, 0.01, 0.99, 0.01), SRC()],
    levels: [0.8, 0.2],
    fills: [levelsFill(0.8, 0.2, 'rgba(126, 87, 194, 0.08)')],
    plots: [{ key: 'lrsi', title: 'LRSI', color: '#7E57C2' }],
    calc: (bars, p) => ({ lrsi: laguerreRsi(source(bars, p.source), p.gamma) }),
  },
  gator: {
    name: t('ind.gator.name'), short: 'Gator', description: t('ind.gator.desc'), category: 'Oscillators', overlay: false,
    params: [
      P('jaw', t('ind.p.jawLength'), 13), P('jawOffset', t('ind.p.jawOffset'), 8, 0, 100), P('teeth', t('ind.p.teethLength'), 8),
      P('teethOffset', t('ind.p.teethOffset'), 5, 0, 100), P('lips', t('ind.p.lipsLength'), 5), P('lipsOffset', t('ind.p.lipsOffset'), 3, 0, 100),
    ],
    plots: [
      { key: 'upper', title: t('ind.plot.upper'), type: 'histogram', colorFn: (i, out) => (!(out.upper[i] < out.upper[i - 1]) ? '#26A69A' : '#EF5350') },
      { key: 'lower', title: t('ind.plot.lower'), type: 'histogram', colorFn: (i, out) => (!(out.lower[i] > out.lower[i - 1]) ? '#26A69A' : '#EF5350') },
    ],
    calc: (bars, p) => {
      const { jaw, teeth, lips } = alligator(bars, p.jaw, p.jawOffset, p.teeth, p.teethOffset, p.lips, p.lipsOffset);
      return { upper: jaw.map((v, i) => Math.abs(v - teeth[i])), lower: teeth.map((v, i) => -Math.abs(v - lips[i])) };
    },
  },
  imi: {
    name: t('ind.imi.name'), short: 'IMI', description: t('ind.imi.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14)],
    levels: [70, 30],
    fills: [levelsFill(70, 30, 'rgba(126, 87, 194, 0.08)')],
    plots: [{ key: 'imi', title: 'IMI', color: '#7E57C2' }],
    calc: (bars, p) => ({ imi: imi(bars, p.length) }),
  },
  zscore: {
    name: t('ind.zscore.name'), short: 'Z-Score', description: t('ind.zscore.desc'), category: 'Oscillators', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 20), SRC()],
    levels: [2, 0, -2],
    fills: [levelsFill(2, -2, 'rgba(33, 150, 243, 0.07)')],
    plots: [{ key: 'z', title: 'Z', color: studyBlue }],
    calc: (bars, p) => ({ z: zscore(source(bars, p.source), p.length) }),
  },

  // --- Momentum ---------------------------------------------------------------------
  macd: {
    name: t('ind.macd.name'), short: 'MACD', description: t('ind.macd.desc'), category: 'Momentum', overlay: false,
    params: [P('fast', t('ind.p.fastLength'), 12), P('slow', t('ind.p.slowLength'), 26), P('signal', t('ind.p.signalLength'), 9), SRC()],
    plots: [
      { key: 'hist', title: t('ind.plot.histogram'), type: 'histogram', colorFn: (i, out) => macdHistColor(out.hist, i) },
      { key: 'macd', title: 'MACD', color: studyBlue },
      { key: 'signal', title: t('ind.plot.signal'), color: '#FF6D00' },
    ],
    calc: (bars, p) => macd(source(bars, p.source), p.fast, p.slow, p.signal),
  },
  ao: {
    name: t('ind.ao.name'), short: 'AO', description: t('ind.ao.desc'), category: 'Momentum', overlay: false,
    params: [],
    plots: [{ key: 'ao', title: 'AO', type: 'histogram', colorFn: (i, out) => (out.ao[i] >= (out.ao[i - 1] ?? -Infinity) ? '#34B886' : '#EC5246') }],
    calc: (bars) => { const h = source(bars, 'hl2'), a = sma(h, 5), b = sma(h, 34); return { ao: a.map((v, i) => v - b[i]) }; },
  },
  mom: {
    name: t('ind.mom.name'), short: 'Mom', description: t('ind.mom.desc'), category: 'Momentum', overlay: false,
    params: [P('length', t('ind.p.length'), 10), SRC()],
    levels: [0],
    plots: [{ key: 'mom', title: 'Mom', color: studyBlue }],
    calc: (bars, p) => ({ mom: change(source(bars, p.source), p.length) }),
  },
  roc: {
    name: t('ind.roc.name'), short: 'ROC', description: t('ind.roc.desc'), category: 'Momentum', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 9), SRC()],
    levels: [0],
    plots: [{ key: 'roc', title: 'ROC', color: studyBlue }],
    calc: (bars, p) => ({ roc: roc(source(bars, p.source), p.length) }),
  },
  bop: {
    name: t('ind.bop.name'), short: 'BoP', description: t('ind.bop.desc'), category: 'Momentum', overlay: false, precision: 2,
    params: [],
    levels: [0],
    plots: [{ key: 'bop', title: 'BoP', color: '#EC5246' }],
    calc: (bars) => ({ bop: bars.map((b) => (b.high === b.low ? 0 : (b.close - b.open) / (b.high - b.low))) }),
  },
  efi: {
    name: t('ind.efi.name'), short: 'EFI', description: t('ind.efi.desc'), category: 'Momentum', overlay: false, format: 'volume',
    params: [P('length', t('ind.p.length'), 13)],
    levels: [0],
    plots: [{ key: 'efi', title: 'EFI', color: '#EC5246' }],
    calc: (bars, p) => ({ efi: ema(change(source(bars)).map((v, i) => v * bars[i].volume), p.length) }),
  },
  ppo: {
    name: t('ind.ppo.name'), short: 'PPO', description: t('ind.ppo.desc'), category: 'Momentum', overlay: false, precision: 2,
    params: [P('fast', t('ind.p.fastLength'), 12), P('slow', t('ind.p.slowLength'), 26), P('signal', t('ind.p.signalLength'), 9), SRC()],
    plots: [
      { key: 'hist', title: t('ind.plot.histogram'), type: 'histogram', colorFn: (i, out) => macdHistColor(out.hist, i) },
      { key: 'ppo', title: 'PPO', color: studyBlue },
      { key: 'signal', title: t('ind.plot.signal'), color: '#FF6D00' },
    ],
    calc: (bars, p) => ppo(source(bars, p.source), p.fast, p.slow, p.signal),
  },
  kst: {
    name: t('ind.kst.name'), short: 'KST', description: t('ind.kst.desc'), category: 'Momentum', overlay: false, precision: 2,
    params: [
      P('roc1', 'ROC #1', 10), P('roc2', 'ROC #2', 15), P('roc3', 'ROC #3', 20), P('roc4', 'ROC #4', 30),
      P('sma1', 'SMA #1', 10), P('sma2', 'SMA #2', 10), P('sma3', 'SMA #3', 10), P('sma4', 'SMA #4', 15), P('signal', t('ind.p.signalLength'), 9),
    ],
    levels: [0],
    plots: [{ key: 'kst', title: 'KST', color: '#009688' }, { key: 'signal', title: t('ind.plot.signal'), color: '#F44336' }],
    calc: (bars, p) => kst(source(bars), p.roc1, p.roc2, p.roc3, p.roc4, p.sma1, p.sma2, p.sma3, p.sma4, p.signal),
  },
  elderray: {
    name: t('ind.elderray.name'), short: 'Elder Ray', description: t('ind.elderray.desc'), category: 'Momentum', overlay: false,
    params: [P('length', t('ind.p.lengthOf', { name: 'EMA' }), 13)],
    plots: [{ key: 'bull', title: t('ind.plot.bullPower'), type: 'histogram', color: '#26A69A' }, { key: 'bear', title: t('ind.plot.bearPower'), type: 'histogram', color: '#EF5350' }],
    calc: (bars, p) => elderRay(bars, p.length),
  },
  qstick: {
    name: t('ind.qstick.name'), short: 'Qstick', description: t('ind.qstick.desc'), category: 'Momentum', overlay: false,
    params: [P('length', t('ind.p.length'), 8)],
    levels: [0],
    plots: [{ key: 'q', title: 'Qstick', color: studyBlue }],
    calc: (bars, p) => ({ q: qstick(bars, p.length) }),
  },
  ac: {
    name: t('ind.ac.name'), short: 'AC', description: t('ind.ac.desc'), category: 'Momentum', overlay: false,
    params: [],
    plots: [{ key: 'ac', title: 'AC', type: 'histogram', colorFn: (i, out) => (!(out.ac[i] < out.ac[i - 1]) ? '#34B886' : '#EC5246') }],
    calc: (bars) => {
      const h = source(bars, 'hl2'), a = sma(h, 5), b = sma(h, 34), ao = a.map((v, i) => v - b[i]), s = sma(ao, 5);
      return { ac: ao.map((v, i) => v - s[i]) };
    },
  },
  squeeze: {
    name: t('ind.squeeze.name'), short: 'Squeeze', description: t('ind.squeeze.desc'), category: 'Momentum', overlay: false,
    params: [
      P('length', t('ind.p.lengthOf', { name: 'BB' }), 20), P('mult', t('ind.p.bbStdDev'), 2, 0.1, 10, 0.1),
      P('kcLength', t('ind.p.lengthOf', { name: 'KC' }), 20, 2), P('kcMult', t('ind.p.multOf', { name: 'KC' }), 1.5, 0.1, 10, 0.1),
    ],
    plots: [
      { key: 'value', title: t('ind.plot.momentum'), type: 'histogram', colorFn: (i, out) => macdHistColor(out.value, i) },
      // dots on the zero line: red = squeeze on, green = released, blue = neither
      { key: 'sqz', title: 'Squeeze', type: 'dots', colorFn: (i, out) => (out.state[i] === 1 ? '#F23645' : out.state[i] === -1 ? '#089981' : studyBlue) },
    ],
    calc: (bars, p) => {
      const { value, state } = squeeze(bars, p.length, p.mult, p.kcLength, p.kcMult);
      return { value, state, sqz: state.map((s) => (isNum(s) ? 0 : NaN)) };
    },
  },

  // --- Trend strength ---------------------------------------------------------------
  adx: {
    name: t('ind.adx.name'), short: 'DMI', description: t('ind.adx.desc'), category: 'Trend strength', overlay: false, precision: 2,
    params: [P('diLength', t('ind.p.lengthOf', { name: 'DI' }), 14), P('adxLength', t('ind.p.smoothingOf', { name: 'ADX' }), 14)],
    plots: [
      { key: 'adx', title: 'ADX', color: '#F50057' },
      { key: 'plus', title: '+DI', color: studyBlue },
      { key: 'minus', title: '−DI', color: '#FF6D00' },
    ],
    calc: (bars, p) => dmi(bars, p.diLength, p.adxLength),
  },
  aroon: {
    name: t('ind.aroon.name'), short: 'Aroon', description: t('ind.aroon.desc'), category: 'Trend strength', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14)],
    plots: [{ key: 'up', title: t('ind.plot.up'), color: '#FB8C00' }, { key: 'down', title: t('ind.plot.down'), color: studyBlue }],
    calc: (bars, p) => {
      const hs = barsSinceExtreme(pick(bars, 'high'), p.length, (a, b) => a > b);
      const ls = barsSinceExtreme(pick(bars, 'low'), p.length, (a, b) => a < b);
      return { up: hs.map((v) => (100 * (p.length - v)) / p.length), down: ls.map((v) => (100 * (p.length - v)) / p.length) };
    },
  },
  vortex: {
    name: t('ind.vortex.name'), short: 'VI', description: t('ind.vortex.desc'), category: 'Trend strength', overlay: false, precision: 3,
    params: [P('length', t('ind.p.length'), 14)],
    plots: [{ key: 'plus', title: 'VI+', color: studyBlue }, { key: 'minus', title: 'VI−', color: '#E91E63' }],
    calc: (bars, p) => {
      const vp = bars.map((b, i) => (i ? Math.abs(b.high - bars[i - 1].low) : NaN));
      const vm = bars.map((b, i) => (i ? Math.abs(b.low - bars[i - 1].high) : NaN));
      const t = sum(tr(bars), p.length), sp = sum(vp, p.length), sm = sum(vm, p.length);
      return { plus: sp.map((v, i) => v / t[i]), minus: sm.map((v, i) => v / t[i]) };
    },
  },
  chop: {
    name: t('ind.chop.name'), short: 'CHOP', description: t('ind.chop.desc'), category: 'Trend strength', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14)],
    levels: [61.8, 38.2],
    fills: [levelsFill(61.8, 38.2, 'rgba(33, 150, 243, 0.07)')],
    plots: [{ key: 'chop', title: 'CHOP', color: studyBlue }],
    calc: (bars, p) => {
      const s = sum(tr(bars), p.length);
      const hh = highest(pick(bars, 'high'), p.length), ll = lowest(pick(bars, 'low'), p.length);
      return { chop: s.map((v, i) => (100 * Math.log10(v / (hh[i] - ll[i]))) / Math.log10(p.length)) };
    },
  },
  lrslope: {
    name: t('ind.lrslope.name'), short: 'LR Slope', description: t('ind.lrslope.desc'), category: 'Trend strength', overlay: false,
    params: [P('length', t('ind.p.length'), 20, 2), SRC()],
    levels: [0],
    plots: [{ key: 'slope', title: t('ind.plot.slope'), color: studyBlue }],
    calc: (bars, p) => ({ slope: linregSlope(source(bars, p.source), p.length) }),
  },
  rwi: {
    name: t('ind.rwi.name'), short: 'RWI', description: t('ind.rwi.desc'), category: 'Trend strength', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14)],
    levels: [1],
    plots: [{ key: 'high', title: t('ind.plot.rwiHigh'), color: '#26A69A' }, { key: 'low', title: t('ind.plot.rwiLow'), color: '#EF5350' }],
    calc: (bars, p) => rwi(bars, p.length),
  },
  vhf: {
    name: t('ind.vhf.name'), short: 'VHF', description: t('ind.vhf.desc'), category: 'Trend strength', overlay: false, precision: 3,
    params: [P('length', t('ind.p.length'), 28), SRC()],
    plots: [{ key: 'vhf', title: 'VHF', color: studyBlue }],
    calc: (bars, p) => ({ vhf: vhf(source(bars, p.source), p.length) }),
  },
  er: {
    name: t('ind.er.name'), short: 'ER', description: t('ind.er.desc'), category: 'Trend strength', overlay: false, precision: 3,
    params: [P('length', t('ind.p.length'), 10), SRC()],
    plots: [{ key: 'er', title: 'ER', color: '#D76A00' }],
    calc: (bars, p) => ({ er: er(source(bars, p.source), p.length) }),
  },
  pfe: {
    name: t('ind.pfe.name'), short: 'PFE', description: t('ind.pfe.desc'), category: 'Trend strength', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 10), P('smooth', t('ind.p.smoothing'), 5), SRC()],
    levels: [0],
    plots: [{ key: 'pfe', title: 'PFE', color: studyBlue }],
    calc: (bars, p) => ({ pfe: pfe(source(bars, p.source), p.length, p.smooth) }),
  },

  // --- Volume ------------------------------------------------------------------------
  volume: {
    name: t('ind.volume.name'), short: 'Vol', description: t('ind.volume.desc'), category: 'Volume', overlay: true, scale: 'volume', format: 'volume',
    params: [],
    plots: [{
      key: 'vol', title: t('common.volume'), type: 'histogram',
      colorFn: (i, _out, bars) => alpha(bars[i].close >= bars[i].open ? UP : DOWN, 0.45),
    }],
    calc: (bars) => ({ vol: bars.map((b) => b.volume) }),
  },
  obv: {
    name: t('ind.obv.name'), short: 'OBV', description: t('ind.obv.desc'), category: 'Volume', overlay: false, format: 'volume',
    params: [],
    plots: [{ key: 'obv', title: 'OBV', color: studyBlue }],
    calc: (bars) => ({ obv: obv(bars) }),
  },
  ad: {
    name: t('ind.ad.name'), short: 'A/D', description: t('ind.ad.desc'), category: 'Volume', overlay: false, format: 'volume',
    params: [],
    plots: [{ key: 'ad', title: 'A/D', color: '#999915' }],
    calc: (bars) => ({ ad: cum(bars.map((b) => (b.high === b.low ? 0 : (((b.close - b.low) - (b.high - b.close)) / (b.high - b.low)) * b.volume))) }),
  },
  cmf: {
    name: t('ind.cmf.name'), short: 'CMF', description: t('ind.cmf.desc'), category: 'Volume', overlay: false, precision: 3,
    params: [P('length', t('ind.p.length'), 20)],
    levels: [0],
    plots: [{ key: 'cmf', title: 'CMF', color: '#43A047' }],
    calc: (bars, p) => {
      const mfv = bars.map((b) => (b.high === b.low ? 0 : (((b.close - b.low) - (b.high - b.close)) / (b.high - b.low)) * b.volume));
      const a = sum(mfv, p.length), v = sum(pick(bars, 'volume'), p.length);
      return { cmf: a.map((x, i) => (v[i] ? x / v[i] : 0)) };
    },
  },
  chaikinosc: {
    name: t('ind.chaikinosc.name'), short: 'Chaikin Osc', description: t('ind.chaikinosc.desc'), category: 'Volume', overlay: false, format: 'volume',
    params: [P('fast', t('ind.p.fast'), 3), P('slow', t('ind.p.slow'), 10)],
    levels: [0],
    plots: [{ key: 'osc', title: 'Chaikin Osc', color: '#EC407A' }],
    calc: (bars, p) => {
      const ad = INDICATORS.ad.calc(bars, defaultParams('ad')).ad;
      const f = ema(ad, p.fast), s = ema(ad, p.slow);
      return { osc: f.map((v, i) => v - s[i]) };
    },
  },
  pvt: {
    name: t('ind.pvt.name'), short: 'PVT', description: t('ind.pvt.desc'), category: 'Volume', overlay: false, format: 'volume',
    params: [],
    plots: [{ key: 'pvt', title: 'PVT', color: studyBlue }],
    calc: (bars) => ({ pvt: cum(bars.map((b, i) => (i ? ((b.close - bars[i - 1].close) / bars[i - 1].close) * b.volume : 0))) }),
  },
  volosc: {
    name: t('ind.volosc.name'), short: 'Vol Osc', description: t('ind.volosc.desc'), category: 'Volume', overlay: false, precision: 2,
    params: [P('fast', t('ind.p.shortLength'), 5), P('slow', t('ind.p.longLength'), 10)],
    levels: [0],
    plots: [{ key: 'osc', title: 'Vol Osc', color: studyBlue }],
    calc: (bars, p) => {
      const v = pick(bars, 'volume'), f = ema(v, p.fast), s = ema(v, p.slow);
      return { osc: f.map((x, i) => (s[i] ? (100 * (x - s[i])) / s[i] : 0)) };
    },
  },
  klinger: {
    name: t('ind.klinger.name'), short: 'KVO', description: t('ind.klinger.desc'), category: 'Volume', overlay: false, format: 'volume',
    params: [P('fast', t('ind.p.fastLength'), 34), P('slow', t('ind.p.slowLength'), 55), P('signal', t('ind.p.signalLength'), 13)],
    levels: [0],
    plots: [{ key: 'kvo', title: 'KVO', color: studyBlue }, { key: 'signal', title: t('ind.plot.signal'), color: '#43A047' }],
    calc: (bars, p) => klinger(bars, p.fast, p.slow, p.signal),
  },
  eom: {
    name: t('ind.eom.name'), short: 'EOM', description: t('ind.eom.desc'), category: 'Volume', overlay: false,
    params: [P('length', t('ind.p.length'), 14), P('divisor', t('ind.p.divisor'), 10000, 1, 1e12, 1)],
    levels: [0],
    plots: [{ key: 'eom', title: 'EOM', color: '#43A047' }],
    calc: (bars, p) => ({ eom: eom(bars, p.length, p.divisor) }),
  },
  nvi: {
    name: t('ind.nvi.name'), short: 'NVI', description: t('ind.nvi.desc'), category: 'Volume', overlay: false, precision: 2,
    params: [P('signal', t('ind.p.lengthOf', { name: 'EMA' }), 255)],
    plots: [{ key: 'nvi', title: 'NVI', color: studyBlue }, { key: 'signal', title: 'EMA', color: '#FF6D00', width: 1 }],
    calc: (bars, p) => { const v = nvi(bars); return { nvi: v, signal: ema(v, p.signal) }; },
  },
  pvi: {
    name: t('ind.pvi.name'), short: 'PVI', description: t('ind.pvi.desc'), category: 'Volume', overlay: false, precision: 2,
    params: [P('signal', t('ind.p.lengthOf', { name: 'EMA' }), 255)],
    plots: [{ key: 'pvi', title: 'PVI', color: studyBlue }, { key: 'signal', title: 'EMA', color: '#FF6D00', width: 1 }],
    calc: (bars, p) => { const v = pvi(bars); return { pvi: v, signal: ema(v, p.signal) }; },
  },
  pvo: {
    name: t('ind.pvo.name'), short: 'PVO', description: t('ind.pvo.desc'), category: 'Volume', overlay: false, precision: 2,
    params: [P('fast', t('ind.p.fastLength'), 12), P('slow', t('ind.p.slowLength'), 26), P('signal', t('ind.p.signalLength'), 9)],
    plots: [
      { key: 'hist', title: t('ind.plot.histogram'), type: 'histogram', colorFn: (i, out) => macdHistColor(out.hist, i) },
      { key: 'ppo', title: 'PVO', color: studyBlue },
      { key: 'signal', title: t('ind.plot.signal'), color: '#FF6D00' },
    ],
    calc: (bars, p) => ppo(pick(bars, 'volume'), p.fast, p.slow, p.signal),
  },
  vwmacd: {
    name: t('ind.vwmacd.name'), short: 'VW-MACD', description: t('ind.vwmacd.desc'), category: 'Volume', overlay: false,
    params: [P('fast', t('ind.p.fastLength'), 12), P('slow', t('ind.p.slowLength'), 26), P('signal', t('ind.p.signalLength'), 9)],
    plots: [
      { key: 'hist', title: t('ind.plot.histogram'), type: 'histogram', colorFn: (i, out) => macdHistColor(out.hist, i) },
      { key: 'macd', title: 'VW-MACD', color: studyBlue },
      { key: 'signal', title: t('ind.plot.signal'), color: '#FF6D00' },
    ],
    calc: (bars, p) => vwmacd(bars, p.fast, p.slow, p.signal),
  },

  // --- Volatility ----------------------------------------------------------------------
  atr: {
    name: t('ind.atr.name'), short: 'ATR', description: t('ind.atr.desc'), category: 'Volatility', overlay: false,
    params: [P('length', t('ind.p.length'), 14)],
    plots: [{ key: 'atr', title: 'ATR', color: '#EC5246' }],
    calc: (bars, p) => ({ atr: atr(bars, p.length) }),
  },
  hv: {
    name: t('ind.hv.name'), short: 'HV', description: t('ind.hv.desc'), category: 'Volatility', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 10)],
    plots: [{ key: 'hv', title: 'HV', color: studyBlue }],
    calc: (bars, p, ctx = {}) => {
      const r = bars.map((b, i) => (i ? Math.log(b.close / bars[i - 1].close) : NaN));
      const per = (ctx.tfSec || DAY) > DAY ? 7 : 1;
      return { hv: stdev(r, p.length).map((v) => 100 * v * Math.sqrt(365 / per)) };
    },
  },
  bbw: {
    name: t('ind.bbw.name'), short: 'BBW', description: t('ind.bbw.desc'), category: 'Volatility', overlay: false, precision: 4,
    params: [P('length', t('ind.p.length'), 20), P('mult', t('ind.p.stdDev'), 2, 0.1, 10, 0.1)],
    plots: [{ key: 'w', title: 'BBW', color: studyBlue }],
    calc: (bars, p) => {
      const { upper, lower, basis } = bb(source(bars), p.length, p.mult);
      return { w: upper.map((u, i) => (u - lower[i]) / basis[i]) };
    },
  },
  stdevind: {
    name: t('ind.stdevind.name'), short: 'StdDev', description: t('ind.stdevind.desc'), category: 'Volatility', overlay: false,
    params: [P('length', t('ind.p.length'), 20), SRC()],
    plots: [{ key: 'sd', title: 'StdDev', color: studyBlue }],
    calc: (bars, p) => ({ sd: stdev(source(bars, p.source), p.length) }),
  },
  atrp: {
    name: t('ind.atrp.name'), short: 'ATR %', description: t('ind.atrp.desc'), category: 'Volatility', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14)],
    plots: [{ key: 'atrp', title: 'ATR %', color: '#EC5246' }],
    calc: (bars, p) => ({ atrp: atrp(bars, p.length) }),
  },
  chaikinvol: {
    name: t('ind.chaikinvol.name'), short: 'Chaikin Vol', description: t('ind.chaikinvol.desc'), category: 'Volatility', overlay: false, precision: 2,
    params: [P('length', t('ind.p.lengthOf', { name: 'EMA' }), 10), P('roc', t('ind.p.lengthOf', { name: 'ROC' }), 10)],
    levels: [0],
    plots: [{ key: 'cv', title: 'CV', color: studyBlue }],
    calc: (bars, p) => ({ cv: chaikinVolatility(bars, p.length, p.roc) }),
  },
  ulcer: {
    name: t('ind.ulcer.name'), short: 'Ulcer', description: t('ind.ulcer.desc'), category: 'Volatility', overlay: false, precision: 2,
    params: [P('length', t('ind.p.length'), 14), SRC()],
    plots: [{ key: 'ui', title: 'UI', color: '#EC5246' }],
    calc: (bars, p) => ({ ui: ulcer(source(bars, p.source), p.length) }),
  },
  massindex: {
    name: t('ind.massindex.name'), short: 'Mass', description: t('ind.massindex.desc'), category: 'Volatility', overlay: false, precision: 2,
    params: [P('length', t('ind.p.lengthOf', { name: 'EMA' }), 9), P('sum', t('ind.p.sumLength'), 25)],
    levels: [27, 26.5],
    plots: [{ key: 'mi', title: 'Mass', color: studyBlue }],
    calc: (bars, p) => ({ mi: massIndex(bars, p.length, p.sum) }),
  },
  rvi: {
    name: t('ind.rvi.name'), short: 'RVI', description: t('ind.rvi.desc'), category: 'Volatility', overlay: false, precision: 2,
    params: [P('length', t('ind.p.stdDevLength'), 10), P('smooth', t('ind.p.smoothing'), 14), SRC()],
    levels: [80, 20],
    fills: [levelsFill(80, 20, 'rgba(126, 87, 194, 0.08)')],
    plots: [{ key: 'rvi', title: 'RVI', color: '#7E57C2' }],
    calc: (bars, p) => ({ rvi: rvi(source(bars, p.source), p.length, p.smooth) }),
  },
};

export function defaultParams(type: string, defs = INDICATORS) {
  const out: Record<string, number | string> = {};
  for (const p of defs[type]?.params || []) out[p.key] = p.def;
  return out as ParameterValues;
}

export function indicatorLabel(def: IndicatorDefinition, inst: IndicatorInstance) {
  const vals = (def.params || []).map((p) => inst.params?.[p.key] ?? p.def);
  return vals.length ? `${def.short} ${vals.join(' ')}` : def.short;
}
