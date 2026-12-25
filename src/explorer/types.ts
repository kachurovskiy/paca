import type { Bar, MarketSession } from '../core/types';
import type { AutoTrendline } from '../charting/auto-trendlines';
import type { Candle } from '../charting/types';
import type { BarHistoryResult } from '../core/bar-history';

export type ExplorerTimeframe = '1Hour' | '1Day';
export interface ExplorerAsset { symbol: string; name: string }
export interface ExplorerSnapshot {
  price: number | null; priceAt: number | null;
  bid: number | null; ask: number | null; quoteAt: number | null;
  daily?: Bar; previous?: Bar;
}
export type ExplorerSession = MarketSession;
export interface ExplorerOptions { count: number; timeframe: ExplorerTimeframe; minRewardRisk: number; recentBars: number }
export const DEFAULT_EXPLORER: ExplorerOptions = {count:300,timeframe:'1Hour',minRewardRisk:2,recentBars:3};
export const eligibleExplorerPrice=(price:number|null|undefined):price is number=>price!=null&&Number.isFinite(price)&&price>=1&&price<=1000;
export interface ExplorerReads {
  assets(signal: AbortSignal): Promise<ExplorerAsset[]>;
  snapshots(symbols: string[], signal: AbortSignal): Promise<Record<string,ExplorerSnapshot>>;
  calendar(start: string, end: string, signal: AbortSignal): Promise<ExplorerSession[]>;
  bars(symbols: string[], timeframe: ExplorerTimeframe, start: string, end: string, signal: AbortSignal): Promise<Record<string,Bar[]>>;
}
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
  bars?: Candle[];
}
export interface ExplorerSelection { symbol: string; timeframe: ExplorerTimeframe; line?: AutoTrendline; plan?: BreakoutPlan }
