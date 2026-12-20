import { validSymbol } from './stock';
import type { StockFeed } from './stream';

// BTC is a US-listed ETF. Only the explicit dollar pair selects spot Bitcoin.
export const BITCOIN = 'BTC/USD';
export function chartSymbol(input: string): string {
  const value = input.trim().toUpperCase();
  return value === 'BTCUSD' ? BITCOIN : value;
}

export const validChartSymbol = (value: unknown): value is string => value === BITCOIN || validSymbol(value);
export const chartFeed = (symbol: string, feed: StockFeed) => symbol === BITCOIN ? 'crypto' : feed;
export type ChartFeed = ReturnType<typeof chartFeed>;
