import type { OwnerSubscriptions, StreamHandlers } from '../core/stream';
import type { Bar, Period, PortfolioHistory, Quote, Timeframe } from '../core/types';

export interface MarketReads {
  getTradingDates(start: string, end: string, signal?: AbortSignal): Promise<string[]>;
  getSnapshots(symbols: string[]): Promise<Record<string, Quote>>;
  getBars(symbol: string, timeframe: Timeframe, options?: { extendedHistory?: boolean; includeOvernight?: boolean; signal?: AbortSignal; start?: string; end?: string; limit?: number }): Promise<Bar[]>;
  getPortfolioHistory(period: Period): Promise<PortfolioHistory>;
}

export interface MarketStream {
  watchBitcoin?(listener: Pick<StreamHandlers, 'onTrade' | 'onStatus'>): () => void;
  addListener(handlers: Partial<StreamHandlers>): () => void;
  setOwnerSubscriptions(owner: string, subscriptions: OwnerSubscriptions): void;
  removeOwner(owner: string): void;
}
