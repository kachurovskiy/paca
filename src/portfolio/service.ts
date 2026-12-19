import type { AccountReads } from '../broker/capabilities';
import type { MarketReads } from '../broker/reads';
import type { Account, AccountObservation, MarketClock, Order, Period, PortfolioHistory, Position, TradeActivity } from '../core/types';
import { reconstructTrades, reconstructDirectionalTrades } from './trades';
import { aggregateTradeHistory } from './analytics';
import { aggregateTickerHistory } from './tickers';

export interface PortfolioModel {
  account: Account | null; positions: readonly Position[]; orders: readonly Order[]; clock: MarketClock | null;
  syncedAt: number | null; error: string; history: PortfolioHistory | null; historyError: string;
  loadingActivities: boolean; activities: readonly TradeActivity[]; activitiesComplete: boolean; activitiesError: string;
}
export class Portfolio {
  model: PortfolioModel = { account: null, positions: [], orders: [], clock: null, syncedAt: null, error: '',
    history: null, historyError: '', loadingActivities: false, activities: [], activitiesComplete: false, activitiesError: '' };
  private disposed = false;
  private cachedHistory?: {
    activities: readonly TradeActivity[];
    timeZone: string;
    trades: ReturnType<typeof reconstructTrades>;
    summary: ReturnType<typeof aggregateTradeHistory>;
  };
  private historyRequest = 0;
  private listeners = new Set<() => void>();
  private readonly unwatchAccount: () => void;
  constructor(private readonly reads: Pick<AccountReads, 'getTradeActivities'>, private readonly market: MarketReads,
    private readonly execution: {
      readonly model: { observation: AccountObservation | null; reconciliationError: string | null };
      subscribe(listener: () => void): () => void; reconcile(): Promise<void>;
    }, private readonly now: () => number = Date.now) {
    const update = () => {
      const { observation, reconciliationError } = execution.model;
      this.publish({ ...(observation ? { account: observation.account, positions: observation.positions, orders: observation.orders,
        clock: observation.clock, syncedAt: observation.at } : {}), error: reconciliationError ?? '' });
    };
    this.unwatchAccount = execution.subscribe(update); update();
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<PortfolioModel>): void {
    if (this.disposed) return; this.model = { ...this.model, ...patch }; for (const listener of this.listeners) listener();
  }
  async refresh(): Promise<void> {
    if (this.disposed) return;
    try { await this.execution.reconcile(); }
    catch (error) { this.publish({ error: error instanceof Error ? error.message : 'Account observations unavailable.' }); }
  }
  async performance(period: Period): Promise<void> {
    const request = ++this.historyRequest;
    try { const history = await this.market.getPortfolioHistory(period); if (request === this.historyRequest) this.publish({ history, historyError: '' }); }
    catch (error) { if (request === this.historyRequest) this.publish({ history: null, historyError: error instanceof Error ? error.message : 'Performance unavailable.' }); }
  }
  async history(): Promise<void> {
    if (this.disposed || this.model.loadingActivities) return;
    this.publish({ loadingActivities: true });
    const values = new Map<string, TradeActivity>();
    try {
      let pageToken: string | undefined, complete = false;
      for (let page = 0; page < 100; page++) {
        const result = await this.reads.getTradeActivities({ pageToken }); if (this.disposed) return;
        for (const activity of result.activities) values.set(activity.id, activity);
        if (!result.nextPageToken) { complete = true; break; }
        if (result.nextPageToken === pageToken) throw new Error('History cursor repeated; import is incomplete.');
        pageToken = result.nextPageToken;
      }
      this.publish({ loadingActivities: false, activities: [...values.values()], activitiesComplete: complete, activitiesError: complete ? '' : 'History exceeded the page limit; results are partial.' });
    } catch (error) { this.publish({ loadingActivities: false, activities: [...values.values()], activitiesComplete: false, activitiesError: error instanceof Error ? error.message : 'Trade history unavailable.' }); }
  }
  projection(timeZone: string) {
    // Each import replaces the activity array. Account refreshes only change ticker marks.
    const { activities, activitiesComplete } = this.model;
    if (this.cachedHistory?.activities !== activities || this.cachedHistory.timeZone !== timeZone) {
      const trades = activitiesComplete ? reconstructDirectionalTrades(activities) : reconstructTrades(activities);
      this.cachedHistory = { activities, timeZone, trades, summary: aggregateTradeHistory(trades, timeZone) };
    }
    const { trades, summary } = this.cachedHistory;
    const fresh = this.model.syncedAt !== null && this.now() - this.model.syncedAt <= 30_000;
    return { trades, summary, complete: activitiesComplete,
      tickers: aggregateTickerHistory(trades.trades, symbol => fresh ? this.model.positions.find(position => position.symbol === symbol)?.currentPrice : null) };
  }
  dispose(): void { this.disposed = true; this.unwatchAccount(); this.listeners.clear(); this.historyRequest++; }
}
