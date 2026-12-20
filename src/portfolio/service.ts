import type { AccountReads } from '../broker/capabilities';
import type { MarketReads } from '../broker/reads';
import type { Account, AccountObservation, MarketClock, Order, Period, PortfolioHistory, Position, TradeActivity } from '../core/types';
import { reconstructTrades, reconstructDirectionalTrades } from './trades';
import { aggregateTradeHistory } from './analytics';
import { entryReview, tradeEntries } from './entry-analysis';
import type { HistoryStore } from './history-store';
import { aggregateTickerHistory } from './tickers';

export interface HistoryProgress {
  phase: 'restoring' | 'checking' | 'importing' | 'paused' | 'failed' | 'complete';
  startedAt: number;
  pages: number;
  saved: number;
  added: number;
  through?: string;
  savedAt?: number;
  error?: string;
}

export interface PortfolioModel {
  account: Account | null; positions: readonly Position[]; orders: readonly Order[]; clock: MarketClock | null;
  syncedAt: number | null; error: string; history: PortfolioHistory | null; historyError: string;
  historyProgress: HistoryProgress | null; activities: readonly TradeActivity[]; activitiesComplete: boolean;
  activitiesCheckedAt?: number;
}
export class Portfolio {
  model: PortfolioModel = { account: null, positions: [], orders: [], clock: null, syncedAt: null, error: '',
    history: null, historyError: '', historyProgress: null, activities: [], activitiesComplete: false };
  private disposed = false;
  private cachedHistory?: {
    activities: readonly TradeActivity[];
    trades: ReturnType<typeof reconstructTrades>;
    summary?: { timeZone: string; value: ReturnType<typeof aggregateTradeHistory> };
    analysis?: ReturnType<typeof tradeEntries>;
    review?: ReturnType<typeof entryReview>;
  };
  private historyRequest = 0;
  private importController?: AbortController;
  private historyLoad?: Promise<void>;
  private listeners = new Set<() => void>();
  private readonly unwatchAccount: () => void;
  constructor(private readonly reads: Pick<AccountReads, 'getTradeActivities'>, private readonly market: MarketReads,
    private readonly execution: {
      readonly model: { observation: AccountObservation | null; reconciliationError: string | null };
      subscribe(listener: () => void): () => void; reconcile(): Promise<void>;
    }, private readonly store: HistoryStore, private readonly now: () => number = Date.now) {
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
  pauseHistory(): void { this.importController?.abort(); }

  // Opening the ticket and visiting History can overlap during decryption.
  private loadHistory() {
    return this.historyLoad ??= this.store.load().finally(() => { this.historyLoad = undefined; });
  }

  /** Read just this account's saved pages. Only an explicit import contacts the broker. */
  async restoreHistory(): Promise<void> {
    if (this.disposed || this.model.historyProgress || this.model.activitiesCheckedAt !== undefined) return;
    const { store } = this;
    try {
      await this.loadHistory();
      if (this.model.historyProgress || this.disposed || (!store.complete && !store.count)) return;
      this.publish({ activities: store.snapshot(), activitiesComplete: store.complete, activitiesCheckedAt: store.savedAt });
    } catch (error) {
      if (!this.model.historyProgress) this.publish({ historyProgress: {
        phase: 'failed', startedAt: this.now(), pages: 0, saved: 0, added: 0,
        error: error instanceof Error ? error.message : 'Saved history unavailable.',
      } });
    }
  }

  async history(): Promise<void> {
    if (this.disposed || this.importController) return;
    this.importController = new AbortController();
    const { signal } = this.importController, { store } = this, startedAt = this.now();
    let pages = 0, baseline = store.count;
    const report = (phase: HistoryProgress['phase'], error?: string) => {
      // Preview growing partial results at 100, 200, 400… fills instead of
      // re-running FIFO for every page. Keep a complete snapshot while refreshing.
      const { activities, activitiesComplete } = this.model;
      const preview = !activitiesComplete && store.count >= activities.length * 2;
      const changed = store.count !== activities.length || store.complete !== activitiesComplete;
      this.publish({
        historyProgress: { phase, startedAt, pages, saved: store.count, added: store.count - baseline,
          through: store.through, savedAt: store.savedAt, error },
        ...(phase !== 'importing' || preview ? {
          activitiesCheckedAt: store.savedAt,
          ...(changed ? { activities: store.snapshot(), activitiesComplete: store.complete } : {}),
        } : {}),
      });
    };
    report('restoring');
    try {
      await this.loadHistory();
      baseline = store.count;
      if (signal.aborted) return report('paused');
      report('checking');
      while (!signal.aborted) {
        const page = await this.reads.getTradeActivities({ direction: 'asc', pageToken: store.cursor, signal });
        if (signal.aborted) break;
        await store.append(page, this.now());
        pages++;
        if (store.complete) return report('complete');
        report('importing');
      }
      report('paused');
    } catch (error) {
      if (signal.aborted) report('paused');
      else report('failed', error instanceof Error ? error.message : 'Trade history unavailable.');
    } finally {
      this.importController = undefined;
    }
  }

  private tradeHistory() {
    const { activities, activitiesComplete } = this.model;
    if (this.cachedHistory?.activities !== activities || !!this.cachedHistory.analysis !== activitiesComplete) {
      const trades = activitiesComplete ? reconstructDirectionalTrades(activities) : reconstructTrades(activities);
      this.cachedHistory = { activities, trades,
        analysis: activitiesComplete ? tradeEntries(trades.trades) : undefined };
    }
    return this.cachedHistory;
  }

  entryReview() {
    if (!this.model.activitiesComplete) return;
    const history = this.tradeHistory();
    if (!history.analysis?.length) return;
    return history.review ??= entryReview(history.analysis, history.trades.trades);
  }

  projection(timeZone: string) {
    const history = this.tradeHistory();
    const { trades, analysis } = history;
    if (history.summary?.timeZone !== timeZone) {
      history.summary = { timeZone, value: aggregateTradeHistory(trades, timeZone) };
    }
    const fresh = this.model.syncedAt !== null && this.now() - this.model.syncedAt <= 30_000;
    const marks = new Map(fresh ? this.model.positions.map(p => [p.symbol, p.currentPrice]) : []);
    return { trades, summary: history.summary.value, analysis, complete: this.model.activitiesComplete,
      tickers: aggregateTickerHistory(trades.trades, symbol => marks.get(symbol)) };
  }
  dispose(): void { this.disposed = true; this.pauseHistory(); this.unwatchAccount(); this.listeners.clear(); this.historyRequest++; }
}
