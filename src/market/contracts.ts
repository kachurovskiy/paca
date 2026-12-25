import type { Bar, MarketSession } from '../core/types';

/** Intervals supported by the bulk history endpoint. Single-series reads support every Timeframe. */
export type BatchTimeframe = '1Hour' | '1Day';
export interface MarketAsset { symbol: string; name: string }
export interface StockSnapshot {
  price: number | null; priceAt: number | null;
  bid: number | null; ask: number | null; quoteAt: number | null;
  daily?: Bar; previous?: Bar;
}
/** Provider-neutral, read-only bulk data. No scanner, chart or account execution concepts. */
export interface BatchMarketReads {
  assets(signal: AbortSignal): Promise<MarketAsset[]>;
  snapshots(symbols: string[], signal: AbortSignal): Promise<Record<string, StockSnapshot>>;
  calendar(start: string, end: string, signal: AbortSignal): Promise<MarketSession[]>;
  bars(symbols: string[], timeframe: BatchTimeframe, start: string, end: string, signal: AbortSignal): Promise<Record<string, Bar[]>>;
}
