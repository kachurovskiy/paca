import type { Bar, MarketSession } from '../core/types';
import type { Candle } from '../charting/types';
import type { BarHistoryResult } from '../core/bar-history';
import type { BatchTimeframe, MarketAsset, StockSnapshot, BatchMarketReads } from '../market/contracts';

export type ExplorerTimeframe = BatchTimeframe;
export type ExplorerAsset = MarketAsset;
export type ExplorerSnapshot = StockSnapshot;
export type ExplorerSession = MarketSession;
export interface ExplorerOptions { count: number; timeframe: ExplorerTimeframe }
export const DEFAULT_EXPLORER: ExplorerOptions = {count:300,timeframe:'1Hour'};
export const eligibleExplorerPrice=(price:number|null|undefined):price is number=>price!=null&&Number.isFinite(price)&&price>=1&&price<=1000;
export type ExplorerReads = BatchMarketReads;
export interface ExplorerRanking {
  session: ExplorerSession; rankedAt: number; universe: number; covered: number; rows: ExplorerRow[];
}
export interface ExplorerData extends Pick<ExplorerReads, 'snapshots' | 'calendar'> {
  bars(symbols: string[], timeframe: ExplorerTimeframe, start: string, end: string, signal: AbortSignal,
    cached?: (symbol: string, bars: Bar[]) => void): Promise<Record<string, BarHistoryResult>>;
  ranking(session: ExplorerSession, signal: AbortSignal, refresh: boolean,
    progress: (checked: number, total: number) => void): Promise<ExplorerRanking & { reused: boolean }>;
}
export interface ExplorerRow extends ExplorerAsset {
  /** Estimated session turnover in USD, frozen at ranking time. */
  dollarVolume: number;
  rank: number; snapshot: ExplorerSnapshot;
  state: 'pending' | 'ready' | 'error'; error?: string;
  /** Completed candles from this snapshot, shared by chart cards without additional requests. */
  bars?: readonly Candle[];
}
export interface ExplorerSelection { symbol: string; timeframe: ExplorerTimeframe }
