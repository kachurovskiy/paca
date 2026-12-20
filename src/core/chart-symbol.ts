import { validSymbol } from './stock';
import type { StockFeed } from './stream';

// Bare tickers (including BTC, ETH and GBTC) still refer to US securities.
// An explicit slash also allows one-character bases without aliasing those ETFs.
const pairPattern = /^([A-Z0-9]{1,15})\/(USD|USDC|USDT|BTC)$/;
const compactPattern = /^([A-Z0-9]{2,15})(USD|USDC|USDT|BTC)$/;

export function isCryptoPair(value: unknown): value is `${string}/${string}` {
  const match = typeof value === 'string' && pairPattern.exec(value);
  return !!match && match[1] !== match[2];
}

export function chartSymbol(input: string): string {
  const value = input.trim().toUpperCase();
  const match = compactPattern.exec(value);
  return match && match[1] !== match[2] ? `${match[1]}/${match[2]}` : value;
}

export const validChartSymbol = (value: unknown): value is string => isCryptoPair(value) || validSymbol(value);
export const chartFeed = (symbol: string, feed: StockFeed) => isCryptoPair(symbol) ? 'crypto' : feed;
export type ChartFeed = ReturnType<typeof chartFeed>;
