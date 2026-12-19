import { automaticLimitPrice } from '../core/auto-order';
import { stopLossDistanceError } from '../core/orders';
import type { ExecutionQuote } from '../core/quote';
import { atr, ema } from './indicators';
import type { Candle } from './types';

export function validRiskPercent(value: unknown): value is number {
  return typeof value === 'number' && value >= 0.01 && value <= 100 && Number(value.toFixed(2)) === value;
}

interface Trend {
  side: 'buy' | 'sell';
  fast: number;
  slow: number;
  close: number;
  range: number;
  swing: number;
  time: number;
}

export interface TradePlan {
  side: Trend['side'];
  entry: number;
  stop: number;
  shares: number;
  budget: number;
  risk: number;
  perShare: number;
  cap: 'buying power' | 'share limit' | null;
}

type Unavailable = { reason: string };

/** Use actual OHLC bars from the selected chart, regardless of its rendering style. */
export function analyzeTrend(bars: readonly Candle[]): Trend | Unavailable {
  if (bars.length < 21) return { reason: 'Need at least 21 candles to assess the trend.' };
  // Bound the moving-average warm-up even if years of minute bars have been loaded.
  const sample = bars.slice(-200);
  const closes = sample.map(bar => bar.close);
  const fast = ema(closes, 9).at(-1)!, slow = ema(closes, 21).at(-1)!;
  const { close, time } = sample.at(-1)!;
  const range = atr(sample, 14).at(-1)!;
  if (![fast, slow, close, range].every(n => Number.isFinite(n) && n > 0) || Math.abs(fast - slow) < 1e-8
      || (fast > slow ? close <= fast : close >= fast)) {
    return { reason: 'No clear trend. Price and the 9 and 21 EMAs need to align.' };
  }
  const side = fast > slow ? 'buy' : 'sell';
  const recent = sample.slice(-5);
  const swing = side === 'buy' ? Math.min(...recent.map(b => b.low)) : Math.max(...recent.map(b => b.high));
  return { side, fast, slow, close, range, swing, time };
}

interface Sizing {
  equity: number;
  availableCents: number;
  riskPercent: number;
  shortingEnabled: boolean;
  // A missing live quote permits only a labelled chart-close preview in the UI.
  quote: Pick<ExecutionQuote, 'bid' | 'ask' | 'price'> | null;
}

export function sizeTrade(trend: Trend, { equity, availableCents, riskPercent, shortingEnabled, quote }: Sizing): TradePlan | Unavailable {
  if (!validRiskPercent(riskPercent)) return { reason: 'Enter 0.01 to 100% with up to two decimals.' };
  if (!Number.isFinite(equity) || equity <= 0 || !Number.isSafeInteger(availableCents) || availableCents < 0)
    return { reason: 'Account balances are unavailable.' };
  const { side, close, range, swing } = trend;
  const long = side === 'buy';
  if (!long && !shortingEnabled) return { reason: 'Short selling is disabled for this account.' };
  const { bid, ask, price } = quote ?? { bid: close, ask: close, price: close };
  const entry = automaticLimitPrice(side, bid, ask);
  if (!entry || !price || !Number.isFinite(price) || price <= 0) return { reason: 'Waiting for a valid market quote.' };
  if (long ? price <= trend.fast : price >= trend.fast) return { reason: 'Latest trade no longer confirms the trend.' };

  // Clear the five-bar extreme by one tick, volatility by 1.5 ATR, and the
  // broker's minimum distance from both the limit and the current trade.
  const distance = Math.max(0.01, 1.5 * range);
  const tick = swing >= 1 ? 0.01 : 0.0001;
  const level = long ? Math.min(swing - tick, entry - distance, price - 0.01)
    : Math.max(swing + tick, entry + distance, price + 0.01);
  const stop = automaticLimitPrice(long ? 'sell' : 'buy', level, level);
  if (!stop || stopLossDistanceError(side, stop, entry) || stopLossDistanceError(side, stop, price))
    return { reason: 'No valid stop price for this range.' };

  // Use integer ten-thousandths so fractional-cent prices cannot round up a share.
  const entryUnits = Math.round(entry * 10000);
  const lossUnits = Math.abs(entryUnits - Math.round(stop * 10000));
  const budgetCents = Math.floor(equity * riskPercent);
  const riskShares = Math.floor(budgetCents * 100 / lossUnits);
  // Alpaca values opening shorts at no less than 103% of the current ask.
  const costUnits = long ? entryUnits : Math.max(entryUnits, Math.ceil(ask! * 10300));
  const affordable = Math.floor(availableCents * 100 / costUnits);
  const shares = Math.min(riskShares, affordable, 100_000);
  if (!Number.isSafeInteger(shares) || shares < 1)
    return { reason: riskShares < 1 ? 'One share exceeds the risk budget.' : 'Insufficient buying power for one share.' };
  return { side, entry, stop, shares, budget: budgetCents / 100, risk: shares * lossUnits / 10000,
    perShare: lossUnits / 10000, cap: shares === riskShares ? null : shares === affordable ? 'buying power' : 'share limit' };
}
