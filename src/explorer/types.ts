import type { Bar, MarketSession } from '../core/types';
import type { AutoTrendline } from '../charting/auto-trendlines';
import type { Candle } from '../charting/types';
import type { BarHistoryResult } from '../core/bar-history';
import type { BatchTimeframe, MarketAsset, StockSnapshot, BatchMarketReads } from '../market/contracts';

export type ExplorerTimeframe = BatchTimeframe;
export type ExplorerAsset = MarketAsset;
export type ExplorerSnapshot = StockSnapshot;
export type ExplorerSession = MarketSession;
export interface ExplorerOptions { count: number; timeframe: ExplorerTimeframe; minRewardRisk: number; recentBars: number }
export const DEFAULT_EXPLORER: ExplorerOptions = {count:300,timeframe:'1Hour',minRewardRisk:2,recentBars:3};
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
export interface BreakoutPlan { entry: number; stop: number; target: number; rewardRisk: number; riskPercent: number; entryBasis: 'ask' | 'last trade' }
export interface ExplorerAnalysis {
  reason: string; qualifies: boolean;
  line?: AutoTrendline; barsAgo?: number; plan?: BreakoutPlan;
}
export interface ExplorerRow extends ExplorerAsset {
  /** Estimated session turnover in USD, frozen at ranking time. */
  dollarVolume: number;
  rank: number; snapshot: ExplorerSnapshot;
  state: 'pending' | 'ready' | 'error'; analysis?: ExplorerAnalysis; error?: string;
  /** Completed candles from this scan, shared by chart cards without additional requests. */
  bars?: readonly Candle[];
}
export interface ExplorerSelection { symbol: string; timeframe: ExplorerTimeframe; line?: AutoTrendline; plan?: BreakoutPlan }
