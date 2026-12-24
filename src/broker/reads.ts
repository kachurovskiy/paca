import type { OwnerSubscriptions, StreamHandlers } from '../core/stream';
import type { Bar, Period, PortfolioHistory, Quote, Timeframe } from '../core/types';
import type { OptionSnapshot } from '../core/option-snapshot';

export interface MarketReads {
  getOptionSnapshots?(symbol: string, price: number, signal?: AbortSignal): Promise<OptionSnapshot[]>;
  getCryptoPairs?(): Promise<string[]>;
  getTradingDates(start: string, end: string, signal?: AbortSignal): Promise<string[]>;
  getSnapshots(symbols: string[]): Promise<Record<string, Quote>>;
  getBars(symbol: string, timeframe: Timeframe, options?: { extendedHistory?: boolean; includeOvernight?: boolean; feed?: 'sip' | 'boats'; signal?: AbortSignal; start?: string; end?: string; limit?: number }): Promise<Bar[]>;
  getPortfolioHistory(period: Period): Promise<PortfolioHistory>;
}

export interface MarketStream {
  watchCrypto?(pairs: string[], listener: Pick<StreamHandlers, 'onTrade' | 'onStatus'>): {
    update(pairs: string[]): void; stop(): void;
  };
  addListener(handlers: Partial<StreamHandlers>): () => void;
  setOwnerSubscriptions(owner: string, subscriptions: OwnerSubscriptions): void;
  removeOwner(owner: string): void;
}
