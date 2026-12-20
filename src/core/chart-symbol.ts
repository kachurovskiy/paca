import { isIndex, isObservation, reference } from './reference';
import { validSymbol } from './stock';
import type { StockFeed } from './stream';

// Bare tickers (including BTC, ETH and GBTC) still refer to US securities.
// An explicit slash also allows one-character bases without aliasing those ETFs.
const pairPattern = /^([A-Z0-9]{1,15})\/(USD|USDC|USDT|BTC)$/;
const compactPattern = /^([A-Z0-9]{2,15})(USD|USDC|USDT|BTC)$/;

export function isCryptoPair(value: unknown): value is `${string}/${string}` {
  if (typeof value === 'string' && reference(value)) return false;
  const match = typeof value === 'string' && pairPattern.exec(value);
  return !!match && match[1] !== match[2];
}

export function chartSymbol(input: string): string {
  const value = input.trim().toUpperCase();
  if (value === 'USDJPY') return 'USD/JPY';
  if (value === 'US2Y') return 'US02Y';
  const match = compactPattern.exec(value);
  return match && match[1] !== match[2] ? `${match[1]}/${match[2]}` : value;
}

export const chartOnly = (symbol: string) => isCryptoPair(symbol) || !!reference(symbol);
export const validChartSymbol = (value: unknown): value is string => typeof value === 'string' && (chartOnly(value) || validSymbol(value));
export const chartFeed = (symbol: string, feed: StockFeed) =>
  isCryptoPair(symbol) ? 'crypto' : isIndex(symbol) ? 'index' : isObservation(symbol) ? 'reference' : feed;
export type ChartFeed = ReturnType<typeof chartFeed>;

// Keep six significant digits on small pairs, including prices quoted in BTC.
export function chartPrecision(symbol: string, price: number, stockDigits = 2): number {
  const ref = reference(symbol);
  if (ref) return ref.precision;
  if (!isCryptoPair(symbol) || !Number.isFinite(price) || !price) return stockDigits;
  return Math.max(2, Math.min(12, 5 - Math.floor(Math.log10(Math.abs(price)))));
}
